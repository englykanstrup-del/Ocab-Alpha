// Lager til billedfiler: en privat S3-bucket (Railway Buckets), ellers databasen.
// Filerne er aldrig offentlige; de hentes kun gennem serveren efter login.
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import type pg from "pg";

export type Fil = { data: Buffer; type: string };
export interface Lager {
  navn: string;
  gem(noegle: string, data: Buffer, type: string): Promise<void>;
  hent(noegle: string): Promise<Fil | null>;
  slet(noegle: string): Promise<void>;
}

export function dbLager(db: pg.Pool): Lager {
  return {
    navn: "database",
    async gem(noegle, data, type) {
      await db.query("INSERT INTO billede_fil (noegle, type, data) VALUES ($1, $2, $3) ON CONFLICT (noegle) DO UPDATE SET type = $2, data = $3", [noegle, type, data]);
    },
    async hent(noegle) {
      const r = await db.query("SELECT type, data FROM billede_fil WHERE noegle = $1", [noegle]);
      return r.rows[0] ? { type: r.rows[0].type, data: r.rows[0].data } : null;
    },
    async slet(noegle) { await db.query("DELETE FROM billede_fil WHERE noegle = $1", [noegle]); },
  };
}

// Railway giver BUCKET, ENDPOINT, ACCESS_KEY_ID, SECRET_ACCESS_KEY og REGION (eller AWS_-navnene).
export function lavLager(env: NodeJS.ProcessEnv, db: pg.Pool): Lager {
  const bucket = env.BUCKET ?? env.AWS_S3_BUCKET_NAME;
  const endpoint = env.ENDPOINT ?? env.AWS_ENDPOINT_URL;
  const id = env.ACCESS_KEY_ID ?? env.AWS_ACCESS_KEY_ID;
  const hemmelig = env.SECRET_ACCESS_KEY ?? env.AWS_SECRET_ACCESS_KEY;
  if (!bucket || !endpoint || !id || !hemmelig) return dbLager(db);
  const s3 = new S3Client({
    endpoint,
    region: env.REGION ?? env.AWS_DEFAULT_REGION ?? "auto",
    credentials: { accessKeyId: id, secretAccessKey: hemmelig },
    forcePathStyle: env.BUCKET_PATH_STYLE === "1",
  });
  return {
    navn: "bucket",
    async gem(noegle, data, type) {
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key: noegle, Body: data, ContentType: type }));
    },
    async hent(noegle) {
      try {
        const r = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: noegle }));
        return { type: r.ContentType ?? "image/jpeg", data: Buffer.from(await r.Body!.transformToByteArray()) };
      } catch (e) {
        if ((e as { name?: string }).name === "NoSuchKey") return null;
        throw e;
      }
    },
    async slet(noegle) { await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: noegle })); },
  };
}
