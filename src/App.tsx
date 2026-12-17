import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { PlatformProvider, usePlatform } from './context/PlatformContext';
import { HomePage } from './pages/HomePage';
import { TerminalWorkspacePage } from './pages/TerminalWorkspacePage';
import { PublicTradingToolsPage } from './pages/PublicTradingToolsPage';
import { LoginPage } from './pages/LoginPage';
import { MemberDashboard } from './pages/MemberDashboard';
import { CommunityPage } from './pages/CommunityPage';
import { LiveSessionsPage } from './pages/LiveSessionsPage';
import { PracticeArenaPage } from './pages/PracticeArenaPage';
import { AIAnalystPage } from './pages/AIAnalystPage';
import { AcademyPage } from './pages/AcademyPage';
import { CourseDetailPage } from './pages/CourseDetailPage';
import { ProfilePage } from './pages/ProfilePage';
import { ScamAlertPage } from './pages/ScamAlertPage';
import { AdminDashboard } from './pages/AdminDashboard';

const RequireAdmin: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { currentUser, authLoading } = usePlatform();
  if (authLoading) {
    return (
      <div className="min-h-screen bg-[#08090B] text-[#9297A1] flex items-center justify-center text-sm">
        Checking your session…
      </div>
    );
  }
  if (!currentUser) {
    return <Navigate to="/login" replace />;
  }
  if (currentUser.role !== 'admin') {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
};

export function App() {
  return (
    <PlatformProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/charts" element={<TerminalWorkspacePage chartFocus />} />
          <Route path="/tools" element={<PublicTradingToolsPage />} />
          <Route path="/community" element={<CommunityPage />} />
          <Route path="/academy" element={<AcademyPage />} />
          <Route path="/academy/:courseId" element={<CourseDetailPage />} />
          <Route path="/sessions" element={<LiveSessionsPage />} />
          <Route path="/arena" element={<PracticeArenaPage />} />
          <Route path="/ai-analyst" element={<AIAnalystPage />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/scam-alert" element={<ScamAlertPage />} />
          <Route path="/login" element={<LoginPage />} />

          {/* Backwards-compatible /app aliases */}
          <Route path="/app" element={<MemberDashboard />} />
          <Route path="/app/community" element={<CommunityPage />} />
          <Route path="/app/sessions" element={<LiveSessionsPage />} />
          <Route path="/app/arena" element={<PracticeArenaPage />} />
          <Route path="/app/ai-analyst" element={<AIAnalystPage />} />
          <Route path="/app/academy" element={<AcademyPage />} />
          <Route path="/app/tools" element={<PublicTradingToolsPage />} />

          <Route
            path="/admin"
            element={
              <RequireAdmin>
                <AdminDashboard />
              </RequireAdmin>
            }
          />

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </PlatformProvider>
  );
}

export default App;
