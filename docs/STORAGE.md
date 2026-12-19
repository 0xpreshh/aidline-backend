# Proof storage

Verifiers upload evidence with `POST /proofs`: photos, receipts and reports. The API keeps the files through a small storage driver in [`src/storage/index.ts`](../src/storage/index.ts) and stores only their keys in the `proofs` table. There are two drivers:

- **`local`** (the default) writes files to a directory on the server's disk.
- **`s3`** writes them to a bucket on Amazon S3 or any S3 compatible service.

Choose with `STORAGE_DRIVER`. This guide covers what each driver needs, every related setting, and a worked example for Cloudflare R2.

## What is stored

Each upload is saved under a key like this:

```
proofs/<proof id>/<position><extension>        the file, for example proofs/1f0c…/0.pdf
proofs/<proof id>/<position>.thumb.png         a thumbnail, for images only, when one can be made
```

The extension comes from the file's checked type (`.jpg`, `.png`, `.webp` or `.pdf`), never from the uploaded name. Files are at most 5 MB each, and an upload has at most 5 of them. If an upload fails partway, the files it already wrote are deleted again.

## Public URLs stay the same with either driver

Clients never talk to the storage backend. Every file is served by the API at:

```
<PUBLIC_BASE_URL>/uploads/<key>
```

The API reads the object from the driver and returns it with `Cache-Control: public, max-age=31536000, immutable`. A key that does not exist returns a JSON `404`. Because of this:

- Proof URLs already linked from the chain keep working when you switch drivers, as long as the files move with you (see [Moving from local to S3](#moving-from-local-to-s3)).
- The bucket does not have to be public. The API signs its own reads, so keep the bucket private.
- `PUBLIC_BASE_URL` must be the address clients use to reach the API, because it is part of every file URL.

## Settings

Every setting is an environment variable, parsed in [`src/config.ts`](../src/config.ts). An empty value counts as unset, so the default applies. See [ENVIRONMENT.md](ENVIRONMENT.md) for the full list.

| Variable               | Default     | Used by | Notes                                                                                                         |
| ---------------------- | ----------- | ------- | ------------------------------------------------------------------------------------------------------------- |
| `STORAGE_DRIVER`       | `local`     | both    | `local` or `s3`. Any other value stops the server at startup                                                  |
| `UPLOAD_DIR`           | `uploads`   | `local` | Directory for the files. A relative path is resolved from the directory the server is started in              |
| `S3_BUCKET`            | empty       | `s3`    | Bucket name. Required with `s3`                                                                               |
| `S3_ACCESS_KEY_ID`     | empty       | `s3`    | Access key. Required with `s3`                                                                                |
| `S3_SECRET_ACCESS_KEY` | empty       | `s3`    | Secret key. Required with `s3`. Treat it as a secret                                                          |
| `S3_SESSION_TOKEN`     | empty       | `s3`    | Only for temporary credentials. Sent as `x-amz-security-token`                                                |
| `S3_REGION`            | `us-east-1` | `s3`    | Region the requests are signed for. Use the value your provider asks for                                      |
| `S3_ENDPOINT`          | empty       | `s3`    | Full URL of an S3 compatible service, with `http://` or `https://`. Leave empty for Amazon S3                 |
| `S3_FORCE_PATH_STYLE`  | `true`      | `s3`    | Only used with `S3_ENDPOINT`. `true` sends `<endpoint>/<bucket>/<key>`, `false` sends `<bucket>.<host>/<key>` |

With `STORAGE_DRIVER=s3`, the server refuses to start unless `S3_BUCKET`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` are all set. `S3_ENDPOINT` must be a valid URL. The other `S3_*` settings are ignored by the `local` driver, and `UPLOAD_DIR` is ignored by the `s3` driver.

## The local driver

```sh
STORAGE_DRIVER=local
UPLOAD_DIR=/data/uploads
```

Files are written to `UPLOAD_DIR/<key>`, so a proof file ends up at `/data/uploads/proofs/<proof id>/0.pdf`. Missing directories are created on the first upload.

What it needs:

- **A disk that survives restarts and deploys.** If the directory is lost, the `proofs` rows and the on chain URIs remain, but the files return `404`. Many hosts, including the free Render plan, give each deploy a fresh filesystem. On those, attach a persistent disk and point `UPLOAD_DIR` at it, or use the `s3` driver. [DEPLOYMENT.md](DEPLOYMENT.md#proof-file-storage) shows how to check which files are missing.
- **Write access for the server's user.** The Docker image runs as the `node` user (uid 1000) from `/app`, so the default `uploads` resolves to `/app/uploads`, which the image creates and gives to `node`. If you mount a volume, make sure uid 1000 can write to it.
- **One instance, or a shared disk.** Each instance only sees its own directory. If you run more than one API instance, they must share the same disk, or files uploaded through one are missing on the others.
- **Backups.** A persistent disk is not a backup. Snapshot it.

Keys are checked before any file is touched: empty segments, `.`, `..`, backslashes and null bytes are rejected, so a request for `/uploads/../…` cannot read outside `UPLOAD_DIR`.

## The S3 driver

```sh
STORAGE_DRIVER=s3
S3_BUCKET=aidline-proofs
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
```

The driver sends plain `PUT`, `GET` and `DELETE` requests for single objects, signed with AWS Signature Version 4 using `node:crypto`. No AWS SDK is installed. It does not create buckets, list objects or use multipart uploads, so:

- **Create the bucket first.** The API will not create it.
- **The key needs object read, write and delete on that bucket.** Those are the only calls made. Scope the key to that one bucket.
- `PUT` stores the file's type as its `Content-Type`, and reads return it from the stored object.

### Where requests go

| `S3_ENDPOINT`                            | `S3_FORCE_PATH_STYLE` | Request URL                                                      |
| ---------------------------------------- | --------------------- | ---------------------------------------------------------------- |
| empty                                    | ignored               | `https://<S3_BUCKET>.s3.<S3_REGION>.amazonaws.com/<key>` (AWS)   |
| set, for example `https://s3.example.io` | `true` (default)      | `https://s3.example.io/<S3_BUCKET>/<key>`                        |
| set, for example `https://s3.example.io` | `false`               | `https://<S3_BUCKET>.s3.example.io/<key>` (virtual hosted style) |

Only the scheme, host and port of `S3_ENDPOINT` are used. Any path in it is replaced by the bucket and key, so do not put the bucket name in the endpoint.

Most S3 compatible services accept path style, which is why it is the default. Switch it off only for a provider that requires virtual hosted URLs, and make sure `<bucket>.<host>` resolves.

### Amazon S3

```sh
STORAGE_DRIVER=s3
S3_BUCKET=aidline-proofs
S3_REGION=eu-west-1          # the bucket's region
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
# S3_ENDPOINT stays empty
```

`S3_REGION` must be the region the bucket was created in, because it is part of both the host name and the signature.

Give the IAM user `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject` on `arn:aws:s3:::aidline-proofs/*`, plus `s3:ListBucket` on `arn:aws:s3:::aidline-proofs`. The API never lists the bucket, but without `s3:ListBucket` S3 answers a request for a missing object with `403` instead of `404`, and the API then returns `500` for a missing file instead of `404`.

## Worked example: Cloudflare R2

R2 is S3 compatible, and its endpoint takes path style requests, so the defaults fit.

1. **Create a bucket.** In the Cloudflare dashboard open **R2 Object Storage**, choose **Create bucket** and name it, for example `aidline-proofs`. Leave public access off: the API serves the files.
2. **Create an API token.** In R2, open **Manage API tokens** and create a token with **Object Read & Write** permission, limited to that bucket. Cloudflare shows an **Access Key ID** and a **Secret Access Key** once. Copy both.
3. **Find the endpoint.** It is `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`, where `<ACCOUNT_ID>` is your Cloudflare account id. The dashboard shows it on the bucket's settings page as the S3 API URL. Use the URL without the bucket name at the end.
4. **Configure the API:**

   ```sh
   STORAGE_DRIVER=s3
   S3_BUCKET=aidline-proofs
   S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
   S3_REGION=auto
   S3_FORCE_PATH_STYLE=true
   S3_ACCESS_KEY_ID=<Access Key ID from step 2>
   S3_SECRET_ACCESS_KEY=<Secret Access Key from step 2>
   ```

   R2 signs with the region `auto`. Requests then go to `https://<ACCOUNT_ID>.r2.cloudflarestorage.com/aidline-proofs/proofs/<proof id>/0.pdf`.

5. **Check it.** Restart the API and upload a proof (see `POST /proofs` in [API.md](API.md)). The response lists each file's URL under `PUBLIC_BASE_URL/uploads/…`. Request one: it should return `200` with the file, and the object should be listed in the bucket in the dashboard.

Keep the secret key in your host's secret settings, never in the repository.

## Moving from local to S3

A key is the same in both drivers: the local file `UPLOAD_DIR/proofs/<id>/0.pdf` is the object `proofs/<id>/0.pdf`. To switch without breaking existing proof URLs:

1. Create the bucket and key as above.
2. Copy everything under `UPLOAD_DIR` into the bucket root, keeping the relative paths, so `UPLOAD_DIR/proofs/…` becomes `proofs/…`. Any S3 client works, for example `aws s3 sync "$UPLOAD_DIR" s3://aidline-proofs/ --endpoint-url "$S3_ENDPOINT"` for an S3 compatible service.
3. Set the `S3_*` settings and `STORAGE_DRIVER=s3`, then restart.
4. Spot check a few existing proof URLs. Uploads made between the copy and the restart are only on the old disk, so copy again after the restart, or pause uploads while you switch.

Nothing in the database changes. Proof files are served from `/uploads/<key>` whichever driver holds them.

## When storage fails

The driver is only called during uploads and file reads. The server does not check the bucket or directory at startup, so a wrong setting shows up on the first upload. Watch the logs after switching.

| What happens                                                  | Result                                                                                                                |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `STORAGE_DRIVER=s3` without bucket or keys                    | The server does not start: `S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are required when STORAGE_DRIVER=s3` |
| Wrong key, secret, region or bucket, or no permission         | `POST /proofs` returns `500`, and the log has `S3 put failed for <key>: HTTP <status>` (often `403`)                  |
| `S3_ENDPOINT` without `http://` or `https://`, or unreachable | `POST /proofs` returns `500`, and the log shows the failed request                                                    |
| Local directory not writable                                  | `POST /proofs` returns `500`, and the log has the filesystem error                                                    |
| File missing (wiped disk, not copied to the bucket)           | `GET /uploads/<key>` returns `404`                                                                                    |
| Bucket unreachable or refusing reads                          | `GET /uploads/<key>` returns `500`, and the log has `S3 get failed for <key>: HTTP <status>`                          |

A failed upload writes no `proofs` row and deletes the files it had already stored, so retrying is safe.
