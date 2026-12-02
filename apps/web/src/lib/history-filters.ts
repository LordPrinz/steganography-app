import {
  JobStatus,
  type JobStatus as JobStatusType,
  OperationType,
  type OperationType as OperationTypeType,
  StegoMethod,
  type StegoMethod as StegoMethodType,
} from "@stego/contracts";

export const OPERATIONS_PATH = "/api/v1/operations";
export const HISTORY_PAGE_SIZE = 20;

export interface HistoryFilters {
  type?: OperationTypeType;
  /** `auto` selects decodes that try every method. */
  method?: StegoMethodType | "auto";
  status?: JobStatusType;
}

/** Filters from the URL; unknown values are dropped rather than sent to the API. */
export function readFilters(params: URLSearchParams): HistoryFilters {
  const filters: HistoryFilters = {};
  const type = OperationType.safeParse(params.get("type"));
  if (type.success) filters.type = type.data;
  const method = params.get("method");
  if (method === "auto") filters.method = "auto";
  else {
    const parsed = StegoMethod.safeParse(method);
    if (parsed.success) filters.method = parsed.data;
  }
  const status = JobStatus.safeParse(params.get("status"));
  if (status.success) filters.status = status.data;
  return filters;
}

/** The history API path for one page with these filters. */
export function historyPath(filters: HistoryFilters, cursor: string | null): string {
  const query = new URLSearchParams({ limit: String(HISTORY_PAGE_SIZE) });
  if (filters.type) query.set("type", filters.type);
  if (filters.method) query.set("method", filters.method);
  if (filters.status) query.set("status", filters.status);
  if (cursor) query.set("cursor", cursor);
  return `${OPERATIONS_PATH}?${query}`;
}
