export interface PageParams {
  page: number;
  pageSize: number;
  offset: number;
}

export function parsePage(query: any): PageParams {
  const page = Math.max(1, parseInt(String(query.page ?? "1"), 10) || 1);
  const pageSize = Math.min(200, Math.max(1, parseInt(String(query.pageSize ?? "50"), 10) || 50));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

export function pageEnvelope<T>(items: T[], total: number, p: PageParams) {
  return {
    data: items,
    page: p.page,
    pageSize: p.pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / p.pageSize)),
  };
}
