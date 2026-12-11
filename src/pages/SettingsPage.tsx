import { Breadcrumb, Breadcrumbs, PageHeader, TabNav } from '@capra/core';
import { Navigate, useParams } from 'react-router-dom';
import { DiagnosticsTab } from './settings/DiagnosticsTab';
import { PreferencesTab } from './settings/PreferencesTab';
import { SetupTab } from './settings/SetupTab';

const TABS = [
  { key: 'setup', name: 'Setup', href: '/settings/setup' },
  { key: 'preferences', name: 'Preferences', href: '/settings/preferences' },
  { key: 'diagnostics', name: 'Diagnostics', href: '/settings/diagnostics' },
] as const;

type TabKey = (typeof TABS)[number]['key'];

const isTab = (value: string | undefined): value is TabKey => TABS.some((tab) => tab.key === value);

function TabBody({ tab }: { tab: TabKey }) {
  switch (tab) {
    case 'setup':
      return <SetupTab />;
    case 'preferences':
      return <PreferencesTab />;
    case 'diagnostics':
      return <DiagnosticsTab />;
    default: {
      const unreachable: never = tab;
      throw new Error(`Unhandled tab: ${String(unreachable)}`);
    }
  }
}

export function SettingsPage() {
  const { tab } = useParams();
  if (!isTab(tab)) return <Navigate to="/settings/setup" replace />;

  return (
    <div className="page">
      <PageHeader
        breadcrumbs={
          <Breadcrumbs>
            <Breadcrumb>Settings</Breadcrumb>
          </Breadcrumbs>
        }
        navigation={<TabNav items={[...TABS]} activeKey={tab} aria-label="Settings sections" />}
      />
      <div className="page-body">
        <TabBody tab={tab} />
      </div>
    </div>
  );
}
