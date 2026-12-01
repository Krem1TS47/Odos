/** Database IDs are opaque. Multiple attempts and manually recorded links can share a job title. */
export type DashboardRecord = { applicationId?: string; auditId?: string };

export function dashboardPath(tab: string, record?: DashboardRecord): string {
  const params = new URLSearchParams();
  if (tab === 'applications') {
    if (record?.applicationId) params.set('applicationId', record.applicationId);
    else if (record?.auditId) params.set('auditId', record.auditId);
  }
  const query = params.toString();
  return 'dashboard.html' + (query ? '?' + query : '') + (tab ? '#' + encodeURIComponent(tab) : '');
}

export function readDashboardRecord(location: Pick<Location, 'search' | 'hash'>): DashboardRecord | undefined {
  const tab = location.hash.replace(/^#\/?/, '').toLowerCase();
  if (tab && tab !== 'applications') return;
  const params = new URLSearchParams(location.search);
  const applicationId = params.get('applicationId');
  if (applicationId) return { applicationId };
  const auditId = params.get('auditId');
  if (auditId) return { auditId };
}
