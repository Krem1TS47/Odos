import React, { useState, useEffect } from 'react';
import { Profile, StoredAnswer, Job, Application, DEFAULT_PROFILE } from '../core/models';
import { repository, compareWithBundled } from '../core/storage/repository';
import { SUBMISSION_REVISION_KEY } from '../core/submissionRetention';
import { ProfileEditor } from './components/ProfileEditor';
import { AnswersEditor } from './components/AnswersEditor';
import { ApplicationsView } from './components/ApplicationsView';
import { SettingsView } from './components/SettingsView';
import { YamlImportModal } from './components/YamlImportModal';
import { Briefcase, UserRound, MessageSquareText, Settings, Monitor } from 'lucide-react';
import { dashboardPath, readDashboardRecord } from '../core/dashboardRoute';
import { Button } from '../components/ui/button';
import bundledConfig from '../core/config/bundledConfig.json';

export type TabKey = 'applications' | 'profile' | 'answers' | 'settings';

export const VALID_TABS: TabKey[] = ['applications', 'profile', 'answers', 'settings'];

export function getInitialTab(): TabKey {
  if (typeof window === 'undefined') return 'profile';
  if (readDashboardRecord(window.location)) return 'applications';

  // 1. Check URL hash (e.g. #applications or #/applications)
  const hash = window.location.hash.replace(/^#[/]?/, '').toLowerCase().trim();
  if (VALID_TABS.includes(hash as TabKey)) {
    return hash as TabKey;
  }

  // 2. Check query string parameter (e.g. ?tab=applications or ?page=applications)
  try {
    const params = new URLSearchParams(window.location.search);
    const tabParam = (params.get('tab') || params.get('page') || '').toLowerCase().trim();
    if (VALID_TABS.includes(tabParam as TabKey)) {
      return tabParam as TabKey;
    }
  } catch {}

  // 3. Fallback to localStorage
  try {
    const savedTab = localStorage.getItem('odos_active_tab')?.toLowerCase().trim();
    if (savedTab && VALID_TABS.includes(savedTab as TabKey)) {
      return savedTab as TabKey;
    }
  } catch {}

  return 'profile';
}

const destinations = [
  { key: 'applications', title: 'Applications', icon: Briefcase },
  { key: 'profile', title: 'Profile', icon: UserRound },
  { key: 'answers', title: 'Saved answers', icon: MessageSquareText },
  { key: 'settings', title: 'Settings', icon: Settings }
] as const;

export const App: React.FC = () => {
  const [activeTab, setActiveTabState] = useState<TabKey>(getInitialTab);
  const [record, setRecord] = useState(() => readDashboardRecord(window.location));
  const [profile, setProfile] = useState<Profile>(DEFAULT_PROFILE);
  const [answers, setAnswers] = useState<StoredAnswer[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [applications, setApplications] = useState<Application[]>([]);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [syncStatus, setSyncStatus] = useState<string | null>(null);
  const [profileIssue, setProfileIssue] = useState<string | null>(null);
  const [yamlDrift, setYamlDrift] = useState<string[]>([]);

  const navigate = (event: React.MouseEvent<HTMLAnchorElement>, tab: TabKey) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    const href = event.currentTarget.href;
    if (window.location.href !== href) window.history.pushState(null, '', href);
    setActiveTabState(tab);
    setRecord(undefined);
    try { localStorage.setItem('odos_active_tab', tab); } catch {}
  };

  const clearRecord = () => {
    window.history.replaceState(null, '', dashboardPath('applications'));
    setRecord(undefined);
  };

  useEffect(() => {
    const handleLocationChange = () => {
      setActiveTabState(getInitialTab());
      setRecord(readDashboardRecord(window.location));
    };
    if (!window.location.hash) {
      window.history.replaceState(null, '', dashboardPath(activeTab, record));
    }
    window.addEventListener('hashchange', handleLocationChange);
    window.addEventListener('popstate', handleLocationChange);
    return () => {
      window.removeEventListener('hashchange', handleLocationChange);
      window.removeEventListener('popstate', handleLocationChange);
    };
  }, []);

  const loadData = async () => {
    try {
      const [loadedProfile, loadedAnswers, loadedJobs, loadedApps] = await Promise.all([
        repository.getProfile(),
        repository.listAnswers(),
        repository.listJobs(),
        repository.listApplications()
      ]);
      setProfile(loadedProfile);
      setAnswers(loadedAnswers);
      setJobs(loadedJobs);
      setApplications(loadedApps);
      const status = repository.getProfileLoadStatus();
      setProfileIssue(status.ok ? null : status.issue);
      try {
        setYamlDrift(compareWithBundled(loadedProfile, loadedAnswers, bundledConfig as any).differences);
      } catch {
        setYamlDrift([]);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleReloadFromYaml = async () => {
    try {
      await repository.syncFromYamlConfig(bundledConfig as any, true);
      const updatedProfile = await repository.getProfile();
      const updatedAnswers = await repository.listAnswers();
      setProfile(updatedProfile);
      setAnswers(updatedAnswers);
      setSyncStatus('Configuration reloaded. ' + updatedAnswers.length + ' saved answers.');
      setTimeout(() => setSyncStatus(null), 3500);

      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({ type: 'SYNC_FROM_REPO_CONFIG' }, () => {
          if (chrome.runtime.lastError) {
            // Service worker inactive fallback
          }
        });
      }
    } catch (err: any) {
      console.error('[Odos Sync Error]', err);
      alert('Failed to sync: ' + (err?.message || 'Unknown error'));
    }
  };

  useEffect(() => {
    loadData();
    const refreshApplications = async () => {
      const [currentJobs, currentApps] = await Promise.all([repository.listJobs(), repository.listApplications()]);
      setJobs(currentJobs);
      setApplications(currentApps);
    };
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && SUBMISSION_REVISION_KEY in changes) void refreshApplications();
    };
    window.addEventListener('focus', refreshApplications);
    globalThis.chrome?.storage?.onChanged?.addListener(onChanged);
    return () => {
      window.removeEventListener('focus', refreshApplications);
      globalThis.chrome?.storage?.onChanged?.removeListener(onChanged);
    };
  }, []);

  return (
    <div className="dashboard-shell">
      <a className="skip-content" href="#dashboard-content" onClick={event => {
        event.preventDefault();
        document.getElementById('dashboard-content')?.focus();
      }}>Skip to content</a>
      <aside className="dashboard-rail">
        <div className="rail-wordmark">Odos</div>
        <nav aria-label="Dashboard">
          {destinations.map(({ key, title, icon: Icon }) => (
            <a key={key} href={dashboardPath(key)} onClick={event => navigate(event, key)}
              aria-current={activeTab === key ? 'page' : undefined}>
              <Icon aria-hidden="true" size={18} strokeWidth={1.6} />{title}
            </a>
          ))}
        </nav>
        <p className="device-label"><Monitor size={16} aria-hidden="true" />On this device</p>
      </aside>

      <main className="dashboard-main" id="dashboard-content" tabIndex={-1}>
        <h1>{destinations.find(item => item.key === activeTab)?.title}</h1>
        {profileIssue && <p role="alert" className="dashboard-notice">Your profile could not be loaded. {profileIssue}</p>}
        {yamlDrift.length > 0 && (activeTab === 'settings' || activeTab === 'profile' || activeTab === 'answers') && (
          <div role="status" className="dashboard-notice">
            <span>The saved data differs from your configuration files ({yamlDrift.join(', ')}).</span>
            <Button variant="outline" size="sm" onClick={() => handleReloadFromYaml().then(loadData)}>Reload from YAML</Button>
          </div>
        )}
        {syncStatus && <p role="status" className="dashboard-notice">{syncStatus}</p>}
        {loading ? <p role="status">Loading your workspace…</p> : (
          <>
            {activeTab === 'profile' && <ProfileEditor profile={profile} onUpdate={loadData} />}
            {activeTab === 'answers' && <AnswersEditor answers={answers} onUpdate={loadData} />}
            {activeTab === 'applications' && <ApplicationsView applications={applications} jobs={jobs} onUpdate={loadData} record={record} onLeaveRecord={clearRecord} />}
            {activeTab === 'settings' && <SettingsView onDataReset={loadData}
              onReload={() => handleReloadFromYaml().then(loadData)} onImport={() => setIsImportModalOpen(true)} />}
          </>
        )}
      </main>
      <YamlImportModal isOpen={isImportModalOpen} onClose={() => setIsImportModalOpen(false)} onSuccess={loadData} />
    </div>
  );
};
