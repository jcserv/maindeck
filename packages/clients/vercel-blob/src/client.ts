import { del, get, put } from "@vercel/blob";

/** Private text objects in a Vercel Blob store. */
export class VercelBlobObjectStore {
  private readonly token: string;

  constructor(token?: string) {
    const resolved = token ?? process.env["BLOB_READ_WRITE_TOKEN"];
    if (!resolved) {
      throw new Error("VercelBlobObjectStore requires BLOB_READ_WRITE_TOKEN.");
    }
    this.token = resolved;
  }

  async put(key: string, body: string, contentType: string): Promise<void> {
    await put(key, body, {
      access: "private",
      contentType,
      allowOverwrite: true,
      addRandomSuffix: false,
      token: this.token,
    });
  }

  /** The object's body, or `null` when the key does not exist. */
  async get(key: string): Promise<string | null> {
    const result = await get(key, { access: "private", token: this.token });
    if (!result || result.statusCode !== 200) return null;
    return await new Response(result.stream).text();
  }

  async deleteMany(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return;
    await del([...keys], { token: this.token });
  }
}
