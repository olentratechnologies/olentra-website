import { Readable } from "node:stream";
import { GridFSBucket, type Db } from "mongodb";
import type { MediaStore } from "../../modules/media/media.service";
import type { ObjectStore } from "./oci.store";

/**
 * Careers images: the private clean OCI bucket when object storage is on (they are served through
 * the realtime service, never directly), otherwise a GridFS bucket of their own.
 */
export function createMediaStore({ db, bucketName, objectStore }: { db: Db; bucketName: string; objectStore?: ObjectStore }): MediaStore {
  if (objectStore) {
    return {
      put: (key, bytes, type) => objectStore.promote(key, bytes, type),
      get: key => objectStore.download(key),
      remove: key => objectStore.remove(key, true),
    };
  }
  const bucket = new GridFSBucket(db, { bucketName });
  return {
    async put(key, bytes) {
      await bucket.delete(key as any).catch(() => undefined);
      await new Promise<void>((resolve, reject) => {
        const upload = bucket.openUploadStreamWithId(key as any, key);
        upload.once("finish", () => resolve()).once("error", reject);
        upload.end(Buffer.from(bytes));
      });
    },
    async get(key) {
      return Readable.toWeb(bucket.openDownloadStream(key as any)) as ReadableStream<Uint8Array>;
    },
    async remove(key) { await bucket.delete(key as any).catch(() => undefined); },
  };
}
