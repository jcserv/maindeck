import {
  DeleteObjectsCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { z } from "zod";

const s3ConfigSchema = z.object({
  region: z.string().min(1),
  endpoint: z.string().optional(),
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
  bucket: z.string().min(1),
});

type S3Config = z.infer<typeof s3ConfigSchema>;

const ENV_NAMES: Record<keyof S3Config, string> = {
  region: "S3_REGION",
  endpoint: "S3_ENDPOINT",
  accessKeyId: "S3_ACCESS_KEY_ID",
  secretAccessKey: "S3_SECRET_ACCESS_KEY",
  bucket: "S3_BUCKET",
};

function loadConfigFromEnv(): S3Config {
  const result = s3ConfigSchema.safeParse({
    region: process.env["S3_REGION"] || undefined,
    endpoint: process.env["S3_ENDPOINT"] || undefined,
    accessKeyId: process.env["S3_ACCESS_KEY_ID"] || undefined,
    secretAccessKey: process.env["S3_SECRET_ACCESS_KEY"] || undefined,
    bucket: process.env["S3_BUCKET"] || undefined,
  });

  if (!result.success) {
    const fields = result.error.flatten().fieldErrors;
    const missing = (Object.keys(fields) as (keyof S3Config)[]).map(
      (k) => ENV_NAMES[k],
    );
    throw new Error(`S3ObjectStore requires ${missing.join(", ")}.`);
  }

  return result.data;
}

/** Text objects in one bucket of any S3-compatible store (AWS S3, R2, B2, MinIO). */
export class S3ObjectStore {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: S3Config = loadConfigFromEnv()) {
    this.bucket = config.bucket;
    this.client = new S3Client({
      region: config.region,
      ...(config.endpoint !== undefined && { endpoint: config.endpoint }),
      forcePathStyle: true,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  async put(key: string, body: string, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  /** The object's body, or `null` when the key does not exist. */
  async get(key: string): Promise<string | null> {
    try {
      const response = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      if (!response.Body) return null;
      return await response.Body.transformToString();
    } catch (err) {
      if (err instanceof Error && err.name === "NoSuchKey") return null;
      throw err;
    }
  }

  async deleteMany(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return;
    await this.client.send(
      new DeleteObjectsCommand({
        Bucket: this.bucket,
        Delete: { Objects: keys.map((Key) => ({ Key })) },
      }),
    );
  }
}
