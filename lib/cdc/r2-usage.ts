import { z } from "zod";
import type { R2UsageSettings } from "#cdc/monitoring-config";

const ENDPOINT = "https://api.cloudflare.com/client/v4/graphql";
const TIMEOUT_MS = 15_000;
export const USAGE_WINDOW_DAYS = 30;

const CLASS_A = new Set([
  "ListBuckets",
  "PutBucket",
  "ListObjects",
  "PutObject",
  "CopyObject",
  "CompleteMultipartUpload",
  "CreateMultipartUpload",
  "LifecycleStorageTierTransition",
  "ListMultipartUploads",
  "UploadPart",
  "UploadPartCopy",
  "ListParts",
  "PutBucketEncryption",
  "PutBucketCors",
  "PutBucketLifecycleConfiguration",
]);
const NOT_CLASS_A = new Set([
  "HeadBucket",
  "HeadObject",
  "GetObject",
  "UsageSummary",
  "GetBucketEncryption",
  "GetBucketLocation",
  "GetBucketCors",
  "GetBucketLifecycleConfiguration",
  "DeleteObject",
  "DeleteBucket",
  "AbortMultipartUpload",
]);

const QUERY = `query CdcR2Usage($accountTag: string!, $startDate: Time, $endDate: Time, $bucketName: string) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      operations: r2OperationsAdaptiveGroups(
        limit: 10000
        filter: { datetime_geq: $startDate, datetime_leq: $endDate, bucketName: $bucketName }
      ) {
        sum { requests }
        dimensions { actionType }
      }
      storage: r2StorageAdaptiveGroups(
        limit: 1
        filter: { datetime_geq: $startDate, datetime_leq: $endDate, bucketName: $bucketName }
        orderBy: [datetime_DESC]
      ) {
        max { payloadSize metadataSize }
        dimensions { datetime }
      }
    }
  }
}`;

const count = z.number().nonnegative();
const ResponseSchema = z.object({
  errors: z.array(z.object({ message: z.string() })).nullish(),
  data: z
    .object({
      viewer: z.object({
        accounts: z.array(
          z.object({
            operations: z.array(
              z.object({
                sum: z.object({ requests: count }),
                dimensions: z.object({ actionType: z.string() }),
              }),
            ),
            storage: z.array(
              z.object({
                max: z.object({ payloadSize: count, metadataSize: count }),
                dimensions: z.object({ datetime: z.string() }),
              }),
            ),
          }),
        ),
      }),
    })
    .nullish(),
});

export interface R2Usage {
  storageBytes: number;
  storageSampledAt: string;
  classAOperations: number;
  unclassifiedActions: string[];
}

export async function readR2Usage(
  settings: R2UsageSettings,
  now: Date,
  fetchImpl: typeof fetch = fetch,
): Promise<R2Usage> {
  const start = new Date(now.getTime() - USAGE_WINDOW_DAYS * 86_400_000);
  const response = await fetchImpl(ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${settings.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      query: QUERY,
      variables: {
        accountTag: settings.accountId,
        bucketName: settings.bucket,
        startDate: start.toISOString(),
        endDate: now.toISOString(),
      },
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Cloudflare analytics failed: HTTP ${response.status}`);
  }
  const parsed = ResponseSchema.safeParse(await response.json());
  if (!parsed.success) {
    throw new Error(
      `Cloudflare analytics response is unusable: ${z.prettifyError(parsed.error)}`,
    );
  }
  const { data, errors } = parsed.data;
  if (errors?.length) {
    throw new Error(
      `Cloudflare analytics failed: ${errors.map((e) => e.message).join("; ")}`,
    );
  }
  const account = data?.viewer.accounts[0];
  const sample = account?.storage[0];
  if (!account || !sample || account.operations.length === 0) {
    throw new Error(
      `Cloudflare analytics returned no storage or no operations for bucket ${settings.bucket}; check the account, the bucket name and the token`,
    );
  }

  const billable = account.operations.filter(
    ({ dimensions }) => !NOT_CLASS_A.has(dimensions.actionType),
  );
  return {
    storageBytes: sample.max.payloadSize + sample.max.metadataSize,
    storageSampledAt: sample.dimensions.datetime,
    classAOperations: billable.reduce((sum, row) => sum + row.sum.requests, 0),
    unclassifiedActions: billable
      .map(({ dimensions }) => dimensions.actionType)
      .filter((action) => !CLASS_A.has(action)),
  };
}
