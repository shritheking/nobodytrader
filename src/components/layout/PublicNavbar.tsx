import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Menu, X, ArrowRight, Shield, LayoutDashboard, LogOut } from 'lucide-react';
import { BrandLogo } from '../common/BrandLogo';
import { usePlatform } from '../../context/PlatformContext';

export const PublicNavbar: React.FC = () => {
  const [mobileOpen, setMobileOpen] = useState(false);
  const { currentUser, logout } = usePlatform();
  const location = useLocation();
  const navigate = useNavigate();

  const navItems = [
    { label: 'Education', href: '/#education' },
    { label: 'Live Sessions', href: '/#sessions' },
    { label: 'Trading Tools', href: '/tools' },
    { label: 'Practice Arena', href: '/#arena' },
    { label: 'Memberships', href: '/#plans' },
    { label: 'FAQ', href: '/#faq' },
  ];

  const handleNavClick = (href: string) => {
    setMobileOpen(false);
    if (href.startsWith('/#')) {
      const id = href.slice(2);
      if (location.pathname !== '/') {
        navigate('/');
        setTimeout(() => {
          document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
        }, 120);
      } else {
        document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
      }
    } else {
      navigate(href);
    }
  };

  return (
    <header className="sticky top-0 z-50 border-b border-slate-800/80 bg-[#080B12]/85 backdrop-blur-xl">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
        <BrandLogo size="sm" showTagline />

        <nav className="hidden lg:flex items-center gap-7">
          {navItems.map((item) => (
            <button
              key={item.label}
              onClick={() => handleNavClick(item.href)}
              className="text-sm font-medium text-slate-300 hover:text-sky-400 transition-colors"
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="hidden lg:flex items-center gap-3">
          {currentUser ? (
            <>
              <Link
                to={currentUser.role === 'admin' ? '/admin' : '/app'}
                className="btn-primary py-2 px-4 text-xs"
              >
                {currentUser.role === 'admin' ? (
                  <>
                    <Shield className="w-4 h-4" /> Admin Console
                  </>
                ) : (
                  <>
                    <LayoutDashboard className="w-4 h-4" /> Member Terminal
                  </>
                )}
              </Link>
              <button
                onClick={() => { void logout(); }}
                className="btn-secondary py-2 px-3 text-xs"
                title="Sign out"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </>
          ) : (
            <>
              <Link to="/login" className="btn-secondary py-2 px-4 text-xs">
                Login
              </Link>
              <Link to="/login?mode=join" className="btn-primary py-2 px-4 text-xs">
                Join Community <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </>
          )}
        </div>

        <button
          onClick={() => setMobileOpen(!mobileOpen)}
          className="lg:hidden p-2 rounded-xl border border-slate-800 text-slate-300 hover:text-white"
          aria-label="Toggle Menu"
        >
          {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
        </button>
      </div>

      {mobileOpen && (
        <div className="lg:hidden border-t border-slate-800 bg-[#0D111B] px-4 py-4 space-y-2">
          {navItems.map((item) => (
            <button
              key={item.label}
              onClick={() => handleNavClick(item.href)}
              className="block w-full text-left px-3 py-2.5 rounded-xl text-sm font-medium text-slate-200 hover:bg-slate-800/70"
            >
              {item.label}
            </button>
          ))}
          <div className="pt-3 border-t border-slate-800 flex flex-col gap-2">
            {currentUser ? (
              <Link
                to={currentUser.role === 'admin' ? '/admin' : '/app'}
                onClick={() => setMobileOpen(false)}
                className="btn-primary w-full"
              >
                Open {currentUser.role === 'admin' ? 'Admin Console' : 'Member Terminal'}
              </Link>
            ) : (
              <>
                <Link
                  to="/login"
                  onClick={() => setMobileOpen(false)}
                  className="btn-secondary w-full"
                >
                  Login
                </Link>
                <Link
                  to="/login?mode=join"
                  onClick={() => setMobileOpen(false)}
                  className="btn-primary w-full"
                >
                  Join Community
                </Link>
              </>
            )}
          </div>
        </div>
      )}
    </header>
  );
};
