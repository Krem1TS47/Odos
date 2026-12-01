import React, { useEffect, useRef, useState } from 'react';
import { Application, ApplicationStatus, ApplicationStatusSchema, Job, ApplicationAudit, submissionDate } from '../../core/models';
import { repository } from '../../core/storage/repository';
import { SUBMISSION_RETENTION_MS } from '../../core/submissionRetention';
import type { DashboardRecord } from '../../core/dashboardRoute';
import { ArrowDown, ArrowUp, ChevronRight, ExternalLink, Plus, Search } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { Label } from '../../components/ui/label';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '../../components/ui/dialog';

interface Props {
  applications: Application[];
  jobs: Job[];
  onUpdate: () => void;
  record?: DashboardRecord;
  onLeaveRecord?: () => void;
}

type ListName = 'active' | 'archive' | 'links';
type Sort = 'newest' | 'oldest' | 'company';
const dates = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const shortDates = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
function formatDate(date: string, short = false) {
  const time = Date.parse(date);
  return Number.isFinite(time) ? (short ? shortDates : dates).format(time) : 'Unknown';
}
function statusLabel(status: string) { return status.charAt(0).toUpperCase() + status.slice(1); }
function displaySource(source: ApplicationAudit['source']) {
  return { manual: 'Manual entry', extension: 'Odos', auto_detection: 'Confirmation page' }[source];
}
function postingLink(url?: string) {
  if (!url) return;
  try {
    const value = new URL(url);
    if (value.protocol === 'https:' || value.protocol === 'http:') return value;
  } catch {}
}

interface HistoryRowProps {
  id: string;
  kind: 'application' | 'audit';
  title: string;
  company: string;
  state: string;
  recorded: string;
  open: boolean;
  protectedPosting?: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}

function HistoryRow({ id, kind, title, company, state, recorded, open, protectedPosting, onToggle, children }: HistoryRowProps) {
  const key = kind + '-' + id;
  return (
    <>
      <tr data-application-id={kind === 'application' ? id : undefined} data-audit-id={kind === 'audit' ? id : undefined}
        className={open ? 'history-row is-open' : 'history-row'}>
        <th scope="row">
          <button type="button" id={'open-' + key} className="record-name" onClick={onToggle}
            aria-expanded={open} aria-controls={'detail-' + key}>
            <span aria-hidden="true" className="company-initial" data-tone={company.charCodeAt(0) % 4}>
              {company.charAt(0).toUpperCase()}
            </span>
            <span><strong>{title}</strong><small>{company}</small></span>
          </button>
        </th>
        <td>
          <span data-status={state} className="record-status">
            <span aria-hidden="true" className="status-dot" />
            {state}
          </span>
          {protectedPosting && <span className="sr-only">Duplicate applications blocked</span>}
        </td>
        <td className="record-date"><time dateTime={recorded} title={formatDate(recorded)}>{formatDate(recorded, true)}</time></td>
        <td className="record-arrow"><button type="button" aria-label={'Details for ' + title + ' at ' + company}
          aria-expanded={open} aria-controls={'detail-' + key} onClick={onToggle}><ChevronRight size={16} aria-hidden="true" /></button></td>
      </tr>
      <tr id={'detail-' + key} hidden={!open} className="history-detail">
        <td colSpan={4}>{open && children}</td>
      </tr>
    </>
  );
}

export const ApplicationsView: React.FC<Props> = ({ applications, jobs, onUpdate, record, onLeaveRecord }) => {
  const [list, setList] = useState<ListName>('active');
  const [archivedLinks, setArchivedLinks] = useState(false);
  const [expanded, setExpanded] = useState<string>();
  const [filterStatus, setFilterStatus] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<Sort>('newest');
  const [snapshotModalApp, setSnapshotModalApp] = useState<{ app: Application; job?: Job } | null>(null);
  const [notesModalApp, setNotesModalApp] = useState<{ app: Application; job?: Job; noteText: string } | null>(null);
  const [audits, setAudits] = useState<ApplicationAudit[] | null>(null);
  const [auditError, setAuditError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const refreshAudits = () => setRefresh(value => value + 1);
  const [isAddAuditModalOpen, setIsAddAuditModalOpen] = useState(false);
  const [newAuditUrl, setNewAuditUrl] = useState('');
  const [newAuditCompany, setNewAuditCompany] = useState('');
  const [newAuditTitle, setNewAuditTitle] = useState('');
  const [newAuditNotes, setNewAuditNotes] = useState('');
  const [missingRecord, setMissingRecord] = useState(false);
  const handled = useRef<string>();
  const focusRequest = useRef<string>();
  useEffect(() => {
    let active = true;
    repository.listApplicationAudits().then(items => {
      if (active) { setAudits(items); setAuditError(false); }
    }).catch(() => { if (active) setAuditError(true); });
    return () => { active = false; };
  }, [applications, refresh]);

  useEffect(() => {
    const { applicationId, auditId } = record || {};
    const key = applicationId ? 'application-' + applicationId : auditId ? 'audit-' + auditId : undefined;
    if (!key) { handled.current = undefined; setMissingRecord(false); return; }
    if (!applicationId && !audits) { setList('links'); return; }
    const item = applicationId ? applications.find(app => app.id === applicationId) : audits?.find(audit => audit.id === auditId);
    const selection = key + (item?.archivedAt ? '/archive' : '/active');
    if (item && handled.current === selection) return;
    setList(applicationId ? (item?.archivedAt ? 'archive' : 'active') : 'links');
    setArchivedLinks(Boolean(item?.archivedAt));
    setSearch(''); setFilterStatus('');
    setMissingRecord(!item);
    setExpanded(item ? key : undefined);
    handled.current = item ? selection : undefined;
    focusRequest.current = item ? key : undefined;
  }, [record, applications, audits]);

  useEffect(() => {
    if (expanded && focusRequest.current === expanded) {
      document.getElementById('open-' + expanded)?.focus();
      focusRequest.current = undefined;
    }
  }, [expanded, list, archivedLinks]);

  useEffect(() => {
    const dates = [
      ...applications.filter(app => app.status === 'submitted' && !app.archivedAt).map(app => submissionDate(app)),
      ...(audits || []).filter(audit => !audit.archivedAt).map(audit => audit.appliedAt)
    ];
    const next = dates.reduce((soonest, date) => {
      const expiry = Date.parse(date || '') + SUBMISSION_RETENTION_MS;
      return Number.isFinite(expiry) ? Math.min(soonest, expiry) : soonest;
    }, Infinity);
    if (!Number.isFinite(next)) return;
    const delay = Math.min(Math.max(0, next - Date.now()), 2_147_483_647);
    const timer = window.setTimeout(onUpdate, delay);
    return () => window.clearTimeout(timer);
  }, [applications, audits, onUpdate]);

  const clearTarget = () => {
    if (record) onLeaveRecord?.();
    setMissingRecord(false);
  };
  const chooseList = (next: ListName, archived = list === 'archive') => {
    clearTarget();
    setList(next);
    setArchivedLinks(archived);
    setExpanded(undefined);
    setFilterStatus(''); setSearch('');
  };
  const toggle = (key: string) => {
    clearTarget();
    setExpanded(current => current === key ? undefined : key);
  };

  const jobsMap = new Map(jobs.map(job => [job.id, job]));
  const query = search.trim().toLowerCase();
  const isLinks = list === 'links';
  const archived = isLinks ? archivedLinks : list === 'archive';
  const compare = (dateA: string, companyA: string, dateB: string, companyB: string) =>
    sort === 'company' ? companyA.localeCompare(companyB) :
      sort === 'oldest' ? Date.parse(dateA) - Date.parse(dateB) : Date.parse(dateB) - Date.parse(dateA);
  const filteredApps = applications.filter(app => {
    const job = jobsMap.get(app.jobId);
    return Boolean(app.archivedAt) === archived && (!filterStatus || app.status === filterStatus) &&
      [job?.title, job?.company].join(' ').toLowerCase().includes(query);
  }).sort((a, b) => compare(submissionDate(a) || a.prefilledAt, jobsMap.get(a.jobId)?.company || '',
    submissionDate(b) || b.prefilledAt, jobsMap.get(b.jobId)?.company || ''));
  const filteredAudits = (audits || []).filter(audit => Boolean(audit.archivedAt) === archived &&
    [audit.company, audit.title, audit.url].join(' ').toLowerCase().includes(query))
    .sort((a, b) => compare(a.appliedAt, a.company, b.appliedAt, b.company));
  const count = isLinks ? filteredAudits.length : filteredApps.length;
  const hasFilters = Boolean(query || filterStatus);
  const handleStatusChange = async (appId: string, newStatus: ApplicationStatus) => {
    try {
      await repository.updateApplicationStatus(appId, newStatus);
      onUpdate();
      refreshAudits();
    } catch (err: any) {
      alert('Error updating status: ' + err.message);
    }
  };

  const handleSaveNote = async () => {
    if (!notesModalApp) return;
    try {
      await repository.addApplicationNote(notesModalApp.app.id, notesModalApp.noteText);
      setNotesModalApp(null);
      onUpdate();
    } catch (err: any) {
      alert('Error saving note: ' + err.message);
    }
  };

  const handleAddManualAudit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAuditUrl.trim() || !newAuditCompany.trim() || !newAuditTitle.trim()) {
      alert('Please fill in Company, Job Title, and Link URL.');
      return;
    }
    try {
      const saved = await repository.recordApplicationAudit({
        url: newAuditUrl.trim(),
        company: newAuditCompany.trim(),
        title: newAuditTitle.trim(),
        notes: newAuditNotes.trim(),
        source: 'manual',
        appliedAt: new Date().toISOString()
      });
      setNewAuditUrl('');
      setNewAuditCompany('');
      setNewAuditTitle('');
      setNewAuditNotes('');
      setIsAddAuditModalOpen(false);
      chooseList('links', Boolean(saved.archivedAt));
      setExpanded('audit-' + saved.id);
      refreshAudits();
      onUpdate();
    } catch (err: any) {
      alert('Failed to record audit link: ' + err.message);
    }
  };

  const handleDeleteAudit = async (auditId: string) => {
    if (!confirm('Remove this link from the applied links log?')) {
      return;
    }
    try {
      await repository.deleteApplicationAudit(auditId);
      refreshAudits();
    } catch (err: any) {
      alert('Failed to delete audit: ' + err.message);
    }
  };

  return (
    <section className="application-history" aria-label="Application history">
      <div className="history-nav">
        <div className="list-switch" role="group" aria-label="Application lists">
          {(['active', 'archive', 'links'] as const).map(name => (
            <button key={name} type="button" aria-pressed={list === name} onClick={() => chooseList(name)}>
              {{ active: 'Active', archive: 'Archive', links: 'Applied links' }[name]}
            </button>
          ))}
        </div>
        <button type="button" className="log-link" onClick={() => setIsAddAuditModalOpen(true)}>
          <Plus size={15} aria-hidden="true" /> Log applied link
        </button>
      </div>

      {missingRecord && <p className="dashboard-notice" role="status">This record is no longer available on this device.</p>}
      <div className="history-toolbar">
        <label className="history-search">
          <Search size={16} aria-hidden="true" />
          <input type="search" aria-label={isLinks ? 'Search applied links' : 'Search applications'}
            placeholder={isLinks ? 'Search company, role or link' : 'Search company or role'}
            value={search} onChange={e => { clearTarget(); setSearch(e.target.value); }} />
        </label>
        {isLinks ? (
          <select aria-label="Applied link history" value={archivedLinks ? 'archive' : 'active'}
            onChange={e => chooseList('links', e.target.value === 'archive')}>
            <option value="active">Active links</option><option value="archive">Archived links</option>
          </select>
        ) : (
          <select aria-label="Filter applications by status" value={filterStatus} onChange={e => { clearTarget(); setFilterStatus(e.target.value); }}>
            <option value="">All statuses</option>
            {ApplicationStatusSchema.options.map(status => <option key={status} value={status}>{statusLabel(status)}</option>)}
          </select>
        )}
        <span role="status" className="record-count">
          {count} {isLinks ? (count === 1 ? 'link' : 'links') : (count === 1 ? 'application' : 'applications')}
        </span>
      </div>

      {isLinks && auditError ? (
        <p role="alert" className="dashboard-notice">Applied links could not be loaded.
          <button type="button" className="text-action" onClick={refreshAudits}>Try again</button></p>
      ) : isLinks && !audits ? (
        <p role="status">Loading applied links…</p>
      ) : count === 0 ? (
        <div className="history-empty">
          <h2>{hasFilters ? 'No matching records' : isLinks ? 'No applied links here yet' : archived ? 'Your archive is empty' : 'No applications yet'}</h2>
          {hasFilters
            ? <button type="button" className="text-action" onClick={() => { setSearch(''); setFilterStatus(''); }}>Clear filters</button>
            : !archived && <p>{isLinks ? 'Log a posting you have already applied to.' : 'Fill a job application with Odos to see it here.'}</p>}
        </div>
      ) : (
        <div className="history-grid">
          <table>
            <caption className="sr-only">{isLinks ? 'Applied links by submission date' : 'Application history. Last recorded shows the submission date when available, otherwise the prefill date.'}</caption>
            <thead><tr>
              <th scope="col" aria-sort={sort === 'company' ? 'ascending' : undefined}>
                <button type="button" className="sort-button" aria-label="Sort by company" onClick={() => setSort('company')}>
                  Role &amp; company{sort === 'company' && <ArrowUp size={13} aria-hidden="true" />}
                </button>
              </th>
              <th scope="col">{isLinks ? 'Source' : 'Status'}</th>
              <th scope="col" aria-sort={sort === 'company' ? undefined : sort === 'newest' ? 'descending' : 'ascending'}>
                <button type="button" className="sort-button" title={isLinks ? 'Date submitted' : 'Submission date if available, otherwise prefill date'}
                  aria-label={'Sort by date, ' + (sort === 'newest' ? 'oldest first' : 'newest first')}
                  onClick={() => setSort(sort === 'newest' ? 'oldest' : 'newest')}>
                  <span className="date-heading">{isLinks ? 'Submitted' : 'Last recorded'}</span><span className="short-date-heading">Date</span>
                  {sort === 'oldest' ? <ArrowUp aria-hidden="true" size={13} /> : <ArrowDown aria-hidden="true" size={13} />}
                </button>
              </th>
              <th scope="col" className="record-arrow"><span className="sr-only">Details</span></th>
            </tr></thead>
            <tbody>
              {isLinks ? filteredAudits.map(item => {
                const key = 'audit-' + item.id;
                const url = postingLink(item.url);
                return (
                  <HistoryRow key={key} id={item.id} kind="audit" title={item.title} company={item.company}
                    state={displaySource(item.source)} recorded={item.appliedAt} open={expanded === key} onToggle={() => toggle(key)}>
                    <dl className="record-facts">
                      <div><dt>Submitted</dt><dd>{formatDate(item.appliedAt)}</dd></div>
                      {item.archivedAt && <div><dt>Archived</dt><dd>{formatDate(item.archivedAt)}</dd></div>}
                      {url && <div><dt>Posting</dt><dd><a href={url.href} target="_blank" rel="noreferrer">{url.hostname} <ExternalLink size={13} /></a></dd></div>}
                      {item.notes && <div><dt>Notes</dt><dd>{item.notes}</dd></div>}
                    </dl>
                    <button type="button" className="text-action" onClick={() => handleDeleteAudit(item.id)}>Remove applied link</button>
                  </HistoryRow>
                );
              }) : filteredApps.map(app => {
                const job = jobsMap.get(app.jobId);
                const url = postingLink(job?.url);
                const key = 'application-' + app.id;
                const submitted = app.submittedAt || (app.status === 'submitted' || app.events?.some(e => e.type === 'status_change' && e.data?.to === 'submitted') ? submissionDate(app) : undefined);
                const title = job?.title || 'Job application';
                const company = job?.company || 'Unknown company';
                const protectedPosting = app.status === 'submitted' && !app.archivedAt;
                return (
                  <HistoryRow key={key} id={app.id} kind="application" title={title} company={company}
                    state={statusLabel(app.status)} recorded={submitted || app.prefilledAt} open={expanded === key}
                    protectedPosting={protectedPosting} onToggle={() => toggle(key)}>
                    <dl className="record-facts">
                      <div><dt>Prefilled</dt><dd>{formatDate(app.prefilledAt)}</dd></div>
                      <div><dt>Submitted</dt><dd>{submitted ? formatDate(submitted) : 'No submission recorded'}</dd></div>
                      {app.archivedAt && <div><dt>Archived</dt><dd>{formatDate(app.archivedAt)}</dd></div>}
                      {url && <div><dt>Posting</dt><dd><a href={url.href} target="_blank" rel="noreferrer">{url.hostname} <ExternalLink size={13} /></a></dd></div>}
                      {app.notes && <div><dt>Notes</dt><dd>{app.notes}</dd></div>}
                    </dl>
                    <div className="detail-actions">
                      <label>Status <select value={app.status} aria-label={'Status for ' + title + ' at ' + company}
                        onChange={e => handleStatusChange(app.id, e.target.value as ApplicationStatus)}>
                        {ApplicationStatusSchema.options.map(status => <option key={status} value={status}>{statusLabel(status)}</option>)}
                      </select></label>
                      <button type="button" className="text-action" onClick={() => setNotesModalApp({ app, job, noteText: '' })}>Add note</button>
                      {Object.keys(app.submittedAnswers || {}).length > 0 && (
                        <button type="button" className="text-action" onClick={() => setSnapshotModalApp({ app, job })}>View submitted answers</button>
                      )}
                    </div>
                    {protectedPosting && <p className="history-hint">Duplicate applications are blocked for 90 days after submission.</p>}
                  </HistoryRow>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {(archived || isLinks) && <p className="history-hint">{archived ? 'Submitted records move to the archive after 90 days.' : 'Applied links help Odos recognize jobs you have already submitted.'}</p>}

      {/* Manual Add Applied Link Modal */}
      <Dialog open={isAddAuditModalOpen} onOpenChange={setIsAddAuditModalOpen}>
        <DialogContent className="max-w-md">
          <form onSubmit={handleAddManualAudit}>
            <DialogHeader>
              <DialogTitle>Log an applied link</DialogTitle>
              <DialogDescription>
                Record a role you already applied to. Odos uses today as the submission date and blocks repeat applications for 90 days.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3 py-3">
              <div className="space-y-1">
                <Label htmlFor="audit-company" className="text-xs">Company</Label>
                <Input
                  id="audit-company"
                  placeholder="e.g. Stripe"
                  value={newAuditCompany}
                  onChange={(e) => setNewAuditCompany(e.target.value)}
                  required
                  className="h-8 text-xs"
                />
              </div>

              <div className="space-y-1">
                <Label htmlFor="audit-title" className="text-xs">Job Title / Role</Label>
                <Input
                  id="audit-title"
                  placeholder="e.g. Senior Software Engineer"
                  value={newAuditTitle}
                  onChange={(e) => setNewAuditTitle(e.target.value)}
                  required
                  className="h-8 text-xs"
                />
              </div>

              <div className="space-y-1">
                <Label htmlFor="audit-url" className="text-xs">Job Posting or Application Link</Label>
                <Input
                  id="audit-url"
                  type="url"
                  placeholder="https://jobs.lever.co/stripe/..."
                  value={newAuditUrl}
                  onChange={(e) => setNewAuditUrl(e.target.value)}
                  required
                  className="h-8 text-xs"
                />
              </div>

              <div className="space-y-1">
                <Label htmlFor="audit-notes" className="text-xs">Notes (optional)</Label>
                <Textarea
                  id="audit-notes"
                  placeholder="e.g. Applied directly on company career site"
                  value={newAuditNotes}
                  onChange={(e) => setNewAuditNotes(e.target.value)}
                  rows={2}
                  className="text-xs"
                />
              </div>
            </div>

            <DialogFooter className="gap-2 sm:gap-0">
              <Button type="button" variant="outline" size="sm" onClick={() => setIsAddAuditModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm">
                Log applied link
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* "What Did I Submit?" Snapshot Modal */}
      <Dialog open={Boolean(snapshotModalApp)} onOpenChange={(open) => !open && setSnapshotModalApp(null)}>
        <DialogContent className="max-w-xl max-h-[85vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>{snapshotModalApp?.job?.company || 'Application'} · Submitted answers</DialogTitle>
            <DialogDescription>
              {snapshotModalApp?.job?.title} • Answers saved at submission time for interview prep.
            </DialogDescription>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto space-y-2 py-2 pr-1 max-h-[60vh]">
            {Object.entries(snapshotModalApp?.app.submittedAnswers || {}).map(([key, val]) => (
              <div key={key} className="rounded-lg border border-border bg-muted/40 p-3">
                <div className="text-[11px] font-semibold text-foreground uppercase tracking-wider">
                  {key.replace(/[_\\[\\]]/g, ' ')}
                </div>
                <div className="mt-1 text-xs text-foreground font-mono whitespace-pre-wrap leading-relaxed">
                  {val}
                </div>
              </div>
            ))}
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setSnapshotModalApp(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Notes Modal */}
      <Dialog open={Boolean(notesModalApp)} onOpenChange={(open) => !open && setNotesModalApp(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Notes for {notesModalApp?.job?.company}</DialogTitle>
            <DialogDescription>
              Record interview dates, contact details, or notes about this role.
            </DialogDescription>
          </DialogHeader>

          {notesModalApp?.app.notes && (
            <div className="p-3 bg-muted/50 rounded-lg border border-border text-xs text-foreground whitespace-pre-wrap max-h-40 overflow-y-auto font-mono">
              {notesModalApp.app.notes}
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="note-input">Add Note</Label>
            <Textarea
              id="note-input"
              rows={3}
              value={notesModalApp?.noteText || ''}
              onChange={(e) => notesModalApp && setNotesModalApp({ ...notesModalApp, noteText: e.target.value })}
              placeholder="e.g. Recruiter phone screen scheduled for next Tuesday..."
            />
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" size="sm" onClick={() => setNotesModalApp(null)}>
              Cancel
            </Button>
            <Button size="sm" onClick={handleSaveNote}>
              Save Note
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
};
