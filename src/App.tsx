import React, { useState, useEffect, useCallback } from 'react';
import { Navbar } from './components/Navbar';
import { Footer } from './components/Footer';
import { HomeView } from './components/HomeView';
import { VoiceAssistantView } from './components/VoiceAssistantView';
import { ProductsView } from './components/ProductsView';
import { DashboardView } from './components/DashboardView';
import { LoginView } from './components/LoginView';
import { SignupView } from './components/SignupView';
import { AuthUser, Lead } from './types';

const parseInitialTab = (): string => {
  if (typeof window === 'undefined') return 'home';
  const hash = window.location.hash.replace(/^#\/?/, '').toLowerCase();
  if (hash === 'assistant' || hash === 'voice-assistant') return 'assistant';
  if (hash === 'products' || hash === 'catalog') return 'products';
  if (hash === 'dashboard' || hash === 'leads') return 'dashboard';
  if (hash === 'login') return 'login';
  if (hash === 'signup') return 'signup';
  return 'home';
};

export default function App() {
  const [currentTab, setCurrentTab] = useState<string>(parseInitialTab);
  const [selectedProduct, setSelectedProduct] = useState<string | null>(null);

  // Hold JWT Bearer token and authenticated user strictly in React memory (never localStorage)
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [leads, setLeads] = useState<Lead[]>([]);

  const hasCrmAccess = Boolean(user && (user.role === 'admin' || user.role === 'sales'));

  const handleLogout = useCallback(() => {
    setAuthToken(null);
    setUser(null);
    setLeads([]);
    setCurrentTab('login');
    window.history.replaceState(null, '', '#login');
  }, []);

  const fetchLeads = useCallback(
    (tokenOverride?: string, userOverride?: AuthUser | null) => {
      const token = tokenOverride ?? authToken;
      const activeUser = userOverride ?? user;
      if (!token || !activeUser || (activeUser.role !== 'admin' && activeUser.role !== 'sales')) {
        return;
      }

      fetch('/api/leads', {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      })
        .then(async (res) => {
          if (res.status === 401) {
            handleLogout();
            return null;
          }
          if (!res.ok) return null;
          return res.json();
        })
        .then((data) => {
          if (data && Array.isArray(data.leads)) {
            setLeads(data.leads);
          }
        })
        .catch(() => {});
    },
    [authToken, user, handleLogout]
  );

  useEffect(() => {
    if (authToken && hasCrmAccess) {
      fetchLeads();
    }

    const handleLeadEvent = () => {
      if (authToken && hasCrmAccess) {
        fetchLeads();
      }
    };

    window.addEventListener('solar_crm_lead_captured', handleLeadEvent);
    return () => {
      window.removeEventListener('solar_crm_lead_captured', handleLeadEvent);
    };
  }, [authToken, hasCrmAccess, fetchLeads]);

  // Title and URL hash synchronization
  useEffect(() => {
    const tabTitles: Record<string, string> = {
      home: 'AI Sales Agent | Home',
      assistant: 'AI Sales Agent | Voice Assistant',
      products: 'AI Sales Agent | Products',
      dashboard: 'AI Sales Agent | Dashboard',
      login: 'AI Sales Agent | Login',
      signup: 'AI Sales Agent | Sign Up',
    };

    document.title = tabTitles[currentTab] || 'AI Sales Agent | Home';

    const targetHash = currentTab === 'home' ? '#home' : `#${currentTab}`;
    if (window.location.hash !== targetHash) {
      window.history.replaceState(null, '', targetHash);
    }
  }, [currentTab]);

  // Listen to browser hash changes (back/forward buttons)
  useEffect(() => {
    const handleHashChange = () => {
      const tab = parseInitialTab();
      setCurrentTab(tab);
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const handleLeadCaptured = () => {
    if (authToken && hasCrmAccess) {
      fetchLeads();
    }
  };

  const handleAuthSuccess = (userData: AuthUser, token: string) => {
    setUser(userData);
    setAuthToken(token);
    if (userData.role === 'admin' || userData.role === 'sales') {
      fetchLeads(token, userData);
    }
    handleNavigate('dashboard');
  };

  const handleNavigate = (tab: string) => {
    if (tab === 'dashboard' && authToken && hasCrmAccess) {
      fetchLeads();
    }
    setCurrentTab(tab);
    const targetHash = tab === 'home' ? '#home' : `#${tab}`;
    window.history.replaceState(null, '', targetHash);
  };

  const handleTalkToAgentAboutProduct = (productName?: string) => {
    if (productName) {
      setSelectedProduct(productName);
    }
    handleNavigate('assistant');
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#f6fbfb] text-[#15242a]">
      {/* Site Header */}
      <Navbar
        currentTab={currentTab}
        setCurrentTab={handleNavigate}
        user={user}
        onLogout={handleLogout}
        leadsCount={hasCrmAccess ? leads.length : undefined}
      />

      {/* Main Page Content */}
      <div className="flex-1">
        {currentTab === 'home' && <HomeView onNavigate={handleNavigate} />}

        {currentTab === 'assistant' && (
          <VoiceAssistantView
            onLeadCaptured={handleLeadCaptured}
            initialProductContext={selectedProduct}
            onClearProductContext={() => setSelectedProduct(null)}
          />
        )}

        {currentTab === 'products' && (
          <ProductsView onTalkToAgent={handleTalkToAgentAboutProduct} />
        )}

        {currentTab === 'dashboard' &&
          (user && authToken ? (
            <DashboardView
              leads={leads}
              user={user}
              authToken={authToken}
              onNavigateToAssistant={() => handleNavigate('assistant')}
              onLogout={handleLogout}
              onAuthExpired={handleLogout}
            />
          ) : (
            <LoginView
              onSuccess={handleAuthSuccess}
              onNavigateToSignup={() => handleNavigate('signup')}
            />
          ))}

        {currentTab === 'login' && (
          <LoginView
            onSuccess={handleAuthSuccess}
            onNavigateToSignup={() => handleNavigate('signup')}
          />
        )}

        {currentTab === 'signup' && (
          <SignupView
            onSuccess={handleAuthSuccess}
            onNavigateToLogin={() => handleNavigate('login')}
          />
        )}
      </div>

      {/* Site Footer */}
      <Footer onNavigate={handleNavigate} />
    </div>
  );
}
