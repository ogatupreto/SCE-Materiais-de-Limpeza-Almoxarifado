import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { NetworkProvider } from './context/NetworkContext';
import { SyncProvider } from './context/SyncContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { PickingPage } from './pages/PickingPage';
import { EntregasPage } from './pages/EntregasPage';
import { NfeCheckPage } from './pages/NfeCheckPage';
import { InventarioPage } from './pages/InventarioPage';
import { EntradasPage } from './pages/EntradasPage';
import { ProductsPage } from './pages/ProductsPage';
import { PostosPage } from './pages/PostosPage';
import { ReportsPage } from './pages/ReportsPage';
import { UsersPage } from './pages/UsersPage';
import { SettingsPage } from './pages/SettingsPage';

function AppRoutes() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        Carregando SCE Almoxarifado...
      </div>
    );
  }

  if (!user) {
    return <LoginPage />;
  }

  if (user.precisa_trocar_senha === 1) {
    return <LoginPage forcePasswordChange initialNick={user.nick} />;
  }

  return (
    <Layout>
      <Routes>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/separacao" element={<PickingPage />} />
        <Route path="/inventario" element={<InventarioPage />} />
        <Route path="/entregas" element={<EntregasPage />} />
        <Route path="/conferir-nfe" element={<NfeCheckPage />} />
        <Route path="/entradas" element={<EntradasPage />} />
        <Route path="/produtos" element={<ProductsPage />} />
        <Route path="/relatorios" element={<ReportsPage />} />
        {user.tier === 'ADMIN' && (
          <>
            <Route path="/postos" element={<PostosPage />} />
            <Route path="/usuarios" element={<UsersPage />} />
            <Route path="/configuracoes" element={<SettingsPage />} />
          </>
        )}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Layout>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <NetworkProvider>
        <AuthProvider>
          <SyncProvider>
            <BrowserRouter>
              <AppRoutes />
            </BrowserRouter>
          </SyncProvider>
        </AuthProvider>
      </NetworkProvider>
    </ErrorBoundary>
  );
}
