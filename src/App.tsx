import { RouterProvider, Toast, VerticalNavigation } from '@capra/core';
import { Book, Cog, HomeOutlined } from '@capra/icons';
import { BrowserRouter, Link, Navigate, Route, Routes, useHref, useLocation, useNavigate } from 'react-router-dom';
import { MonitorProvider } from './data/MonitorContext';
import { PreferencesProvider } from './data/PreferencesContext';
import { DatasetPage } from './pages/DatasetPage';
import { DocumentationPage } from './pages/DocumentationPage';
import { OverviewPage } from './pages/OverviewPage';
import { SettingsPage } from './pages/SettingsPage';
import { ErrorBoundary } from './ui/ErrorBoundary';

const basePath = (globalThis as { CRIBL_BASE_PATH?: string }).CRIBL_BASE_PATH;

function Shell() {
  const navigate = useNavigate();
  const { pathname } = useLocation();

  return (
    <RouterProvider navigate={navigate} useHref={useHref}>
      <div className="app-shell">
        <div className="app-nav">
          <VerticalNavigation>
            <VerticalNavigation.ItemList>
              <VerticalNavigation.Item as={Link} to="/" label="Overview" icon={<HomeOutlined />} isActive={pathname === '/' || pathname.startsWith('/datasets')} />
            </VerticalNavigation.ItemList>
            <VerticalNavigation.Footer>
              <VerticalNavigation.Item
                as={Link}
                to="/docs"
                label="Documentation"
                icon={<Book />}
                isActive={pathname.startsWith('/docs')}
              />
              <VerticalNavigation.Item
                as={Link}
                to="/settings/setup"
                label="Settings"
                icon={<Cog />}
                isActive={pathname.startsWith('/settings')}
              />
            </VerticalNavigation.Footer>
          </VerticalNavigation>
        </div>
        <main className="app-main">
          <ErrorBoundary key={pathname}>
            <Routes>
              <Route path="/" element={<OverviewPage />} />
              <Route path="/datasets/:id" element={<DatasetPage />} />
              <Route path="/docs" element={<DocumentationPage />} />
              <Route path="/settings" element={<Navigate to="/settings/setup" replace />} />
              <Route path="/settings/:tab" element={<SettingsPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </ErrorBoundary>
        </main>
      </div>
    </RouterProvider>
  );
}

export default function App() {
  return (
    <BrowserRouter basename={basePath || undefined}>
      <Toast.Provider />
      <PreferencesProvider>
        <MonitorProvider>
          <Shell />
        </MonitorProvider>
      </PreferencesProvider>
    </BrowserRouter>
  );
}
