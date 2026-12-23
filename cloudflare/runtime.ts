/**
 * Ngữ cảnh chạy của bản Cloudflare Workers.
 *
 * Mã máy chủ gốc được viết cho Netlify Functions: mỗi tệp trong
 * netlify/functions là một hàm (req: Request) => Response, đọc cấu hình qua
 * process.env, đọc/ghi tệp qua @netlify/blobs và truy vấn cơ sở dữ liệu qua
 * db/index.ts (drizzle-orm/netlify-db). Bản Cloudflare giữ nguyên toàn bộ mã đó
 * và chỉ thay ba chỗ nối bằng lớp đệm (cloudflare/shims):
 *
 *   - @netlify/blobs          -> kho R2 (binding BLOBS)
 *   - drizzle-orm/netlify-db  -> drizzle + postgres.js, qua Hyperdrive (binding
 *                                HYPERDRIVE) hoặc chuỗi kết nối DATABASE_URL
 *   - process.env             -> biến và khoá bí mật của Worker (nodejs_compat)
 *
 * Workers không cho dùng lại một kết nối mạng (socket) giữa hai lượt yêu cầu,
 * nên kết nối cơ sở dữ liệu phải thuộc về TỪNG lượt yêu cầu. AsyncLocalStorage
 * giữ ngữ cảnh của lượt đang chạy để các lớp đệm tìm đúng kết nối của lượt đó,
 * trong khi mã gốc vẫn dùng chung một đối tượng `db` như trên Netlify.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import postgres from "postgres";

export interface Env {
  ASSETS: { fetch(input: Request | string): Promise<Response> };
  BLOBS?: R2BucketLike;
  HYPERDRIVE?: { connectionString: string };
  DATABASE_URL?: string;
  [key: string]: unknown;
}

/** Phần nhỏ của R2Bucket mà lớp đệm Blobs dùng tới. */
export interface R2ObjectLike {
  key: string;
  etag: string;
  size: number;
  customMetadata?: Record<string, string>;
  httpMetadata?: { contentType?: string };
}
export interface R2ObjectBodyLike extends R2ObjectLike {
  body: ReadableStream;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
}
export interface R2UploadedPartLike {
  partNumber: number;
  etag: string;
}
export interface R2MultipartUploadLike {
  uploadId: string;
  uploadPart(partNumber: number, value: ArrayBuffer): Promise<R2UploadedPartLike>;
  complete(parts: R2UploadedPartLike[]): Promise<R2ObjectLike>;
  abort(): Promise<void>;
}
export interface R2BucketLike {
  get(key: string, options?: { range?: { offset: number; length: number } }): Promise<R2ObjectBodyLike | null>;
  head(key: string): Promise<R2ObjectLike | null>;
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | string | ReadableStream | Blob,
    options?: { customMetadata?: Record<string, string>; httpMetadata?: { contentType?: string } }
  ): Promise<R2ObjectLike | null>;
  createMultipartUpload(
    key: string,
    options?: { customMetadata?: Record<string, string>; httpMetadata?: { contentType?: string } }
  ): Promise<R2MultipartUploadLike>;
  resumeMultipartUpload(key: string, uploadId: string): R2MultipartUploadLike;
  delete(key: string | string[]): Promise<void>;
  list(options?: { prefix?: string; cursor?: string; limit?: number }): Promise<{
    objects: R2ObjectLike[];
    truncated: boolean;
    cursor?: string;
  }>;
}

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

interface RequestScope {
  env: Env;
  ctx: ExecutionContextLike;
  sql?: postgres.Sql;
  /** Phiên drizzle đã dựng trong lượt này, theo cấu hình gọi drizzle(). */
  dbs: Map<unknown, unknown>;
}

const scopes = new AsyncLocalStorage<RequestScope>();

export function currentScope(): RequestScope {
  const scope = scopes.getStore();
  if (!scope) {
    throw new Error("Không có ngữ cảnh yêu cầu Cloudflare: lớp đệm bị gọi ngoài runInScope().");
  }
  return scope;
}

/** Chạy fn trong ngữ cảnh của một lượt yêu cầu, đóng kết nối cơ sở dữ liệu sau khi xong. */
export async function runInScope<T>(env: Env, ctx: ExecutionContextLike, fn: () => Promise<T>): Promise<T> {
  const scope: RequestScope = { env, ctx, dbs: new Map() };
  try {
    return await scopes.run(scope, fn);
  } finally {
    const sql = scope.sql;
    scope.sql = undefined;
    if (sql) ctx.waitUntil(sql.end({ timeout: 5 }).catch(() => {}));
  }
}

/** Chuỗi kết nối Postgres: ưu tiên Hyperdrive (có gộp kết nối), rồi DATABASE_URL. */
export function databaseUrl(env: Env): string {
  return String(env.HYPERDRIVE?.connectionString || env.DATABASE_URL || "").trim();
}

/**
 * Bỏ các tham số chỉ libpq hiểu khỏi chuỗi kết nối. postgres.js gửi mọi tham số
 * lạ lên máy chủ như một thiết lập, và Postgres từ chối kết nối ("unrecognized
 * configuration parameter"). Chuỗi Neon (Netlify Database) thường kèm
 * channel_binding=require.
 */
export function cleanDatabaseUrl(url: string): string {
  const q = url.indexOf("?");
  if (q < 0) return url;
  const kept = url.slice(q + 1).split("&").filter((p) => p && !/^channel_binding=/i.test(p));
  return url.slice(0, q) + (kept.length ? `?${kept.join("&")}` : "");
}

/** Kết nối postgres.js của lượt yêu cầu hiện tại, tạo lần đầu khi có truy vấn. */
export function requestSql(): postgres.Sql {
  const scope = currentScope();
  if (scope.sql) return scope.sql;

  const url = cleanDatabaseUrl(databaseUrl(scope.env));
  if (!url) {
    throw new Error(
      "Chưa cấu hình cơ sở dữ liệu cho Worker: gắn Hyperdrive (binding HYPERDRIVE) "
        + "hoặc thêm khoá bí mật DATABASE_URL trong Cloudflare."
    );
  }
  const viaHyperdrive = Boolean(scope.env.HYPERDRIVE?.connectionString);
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
  scope.sql = postgres(url, {
    max: 5,
    // Hyperdrive tự lo TLS tới máy chủ gốc; kết nối thẳng thì bắt buộc TLS.
    ssl: viaHyperdrive || local ? false : "require",
    // Không dùng câu lệnh chuẩn bị sẵn có tên: phía sau Hyperdrive có thể còn
    // một bộ gộp kết nối kiểu giao dịch (Supabase Transaction pooler, Neon
    // pooler) vốn không giữ được chúng giữa các giao dịch.
    prepare: false,
    fetch_types: false,
    connect_timeout: 10,
    idle_timeout: 5
  });
  return scope.sql;
}
