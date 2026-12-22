import React, { createContext, useContext, useState } from 'react';
import {
  DEMO_CREDENTIALS,
  INITIAL_ANNOUNCEMENTS,
  INITIAL_CHALLENGES,
  INITIAL_CHAT_MESSAGES,
  INITIAL_CHAT_ROOMS,
  INITIAL_COURSES,
  INITIAL_DIRECT_MESSAGES,
  INITIAL_SESSIONS,
  INITIAL_TICKETS,
  INITIAL_TRADES,
  INITIAL_USERS,
  MEMBERSHIP_PLANS,
} from '../data/mockData';
import type {
  Announcement,
  ChallengeConfig,
  ChatMessage,
  ChatRoom,
  Course,
  DirectMessage,
  LiveSession,
  MembershipPlan,
  MembershipTier,
  SimulatedTrade,
  SupportTicket,
  UserProfile,
  UserRole,
} from '../types';
import { persistAdminSession, persistAdminSessionStatus } from '../services/sessions/sessionsApi';

interface PlatformContextValue {
  currentUser: UserProfile | null;
  role: UserRole;
  loginWithCredentials: (email: string, password: string) => { ok: boolean; error?: string };
  loginAsDemoRole: (targetRole: 'member' | 'admin') => void;
  logout: () => void;

  users: UserProfile[];
  updateUserRoleOrTier: (userId: string, updates: Partial<Pick<UserProfile, 'role' | 'tier' | 'status'>>) => void;
  updateCurrentProfile: (
    updates: Partial<
      Pick<
        UserProfile,
        'name' | 'handle' | 'email' | 'bio' | 'specialty' | 'country' | 'preferredLanguage' | 'experience'
      >
    >
  ) => void;
  notifications: {
    sessionAlerts: boolean;
    killzoneAlerts: boolean;
    communityMentions: boolean;
    riskRuleAlerts: boolean;
  };
  toggleNotification: (key: 'sessionAlerts' | 'killzoneAlerts' | 'communityMentions' | 'riskRuleAlerts') => void;

  rooms: ChatRoom[];
  createRoom: (room: Omit<ChatRoom, 'id' | 'memberCount'>) => void;
  deleteRoom: (roomId: string) => void;

  messages: ChatMessage[];
  sendRoomMessage: (roomId: string, content: string, replyTo?: ChatMessage['replyTo']) => void;
  editMessage: (messageId: string, newContent: string) => void;
  toggleReaction: (messageId: string, emoji: string) => void;
  deleteMessage: (messageId: string) => void;
  togglePinMessage: (messageId: string) => void;

  directMessages: DirectMessage[];
  sendDirectMessage: (peerId: string, content: string) => void;

  sessions: LiveSession[];
  addSession: (session: Omit<LiveSession, 'id'>) => void;
  updateSessionStatus: (sessionId: string, status: LiveSession['status']) => void;

  challenges: ChallengeConfig[];
  activeChallengeId: string;
  setActiveChallengeId: (id: string) => void;
  addChallengeConfig: (cfg: Omit<ChallengeConfig, 'id'>) => void;

  trades: SimulatedTrade[];
  addSimulatedTrade: (trade: Omit<SimulatedTrade, 'id'>) => void;
  deleteSimulatedTrade: (tradeId: string) => void;

  courses: Course[];
  toggleLessonComplete: (courseId: string, lessonId: string) => void;
  addCourse: (course: Omit<Course, 'id'>) => void;
  deleteCourse: (courseId: string) => void;

  announcements: Announcement[];
  addAnnouncement: (ann: Omit<Announcement, 'id' | 'createdAt'>) => void;
  deleteAnnouncement: (id: string) => void;

  plans: MembershipPlan[];
  updatePlanPrice: (tier: MembershipTier, monthlyUSD: number, monthlyINR: number) => void;

  tickets: SupportTicket[];
  submitTicket: (ticket: Omit<SupportTicket, 'id' | 'status' | 'createdAt'>) => void;
  updateTicketStatus: (ticketId: string, status: SupportTicket['status']) => void;
}

const PlatformContext = createContext<PlatformContextValue | null>(null);

export const PlatformProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [users, setUsers] = useState<UserProfile[]>(INITIAL_USERS);
  const [currentUserId, setCurrentUserId] = useState<string | null>('usr-member-1');
  const [notifications, setNotifications] = useState({
    sessionAlerts: true,
    killzoneAlerts: true,
    communityMentions: true,
    riskRuleAlerts: true,
  });

  const [rooms, setRooms] = useState<ChatRoom[]>(INITIAL_CHAT_ROOMS);
  const [messages, setMessages] = useState<ChatMessage[]>(INITIAL_CHAT_MESSAGES);
  const [directMessages, setDirectMessages] = useState<DirectMessage[]>(INITIAL_DIRECT_MESSAGES);
  const [sessions, setSessions] = useState<LiveSession[]>(INITIAL_SESSIONS);
  const [challenges, setChallenges] = useState<ChallengeConfig[]>(INITIAL_CHALLENGES);
  const [activeChallengeId, setActiveChallengeId] = useState<string>(INITIAL_CHALLENGES[1].id);
  const [trades, setTrades] = useState<SimulatedTrade[]>(INITIAL_TRADES);
  const [courses, setCourses] = useState<Course[]>(INITIAL_COURSES);
  const [announcements, setAnnouncements] = useState<Announcement[]>(INITIAL_ANNOUNCEMENTS);
  const [plans, setPlans] = useState<MembershipPlan[]>(MEMBERSHIP_PLANS);
  const [tickets, setTickets] = useState<SupportTicket[]>(INITIAL_TICKETS);

  const currentUser = users.find((u) => u.id === currentUserId) ?? null;
  const role: UserRole = currentUser ? currentUser.role : 'visitor';

  const loginWithCredentials = (email: string, password: string) => {
    const normalized = email.trim().toLowerCase();
    if (
      normalized === DEMO_CREDENTIALS.member.email &&
      password === DEMO_CREDENTIALS.member.password
    ) {
      setCurrentUserId('usr-member-1');
      return { ok: true };
    }
    if (
      normalized === DEMO_CREDENTIALS.admin.email &&
      password === DEMO_CREDENTIALS.admin.password
    ) {
      setCurrentUserId('usr-admin-1');
      return { ok: true };
    }
    return {
      ok: false,
      error: 'Invalid credentials. Use the labeled Demo Credentials below to sign in.',
    };
  };

  const loginAsDemoRole = (targetRole: 'member' | 'admin') => {
    setCurrentUserId(targetRole === 'admin' ? 'usr-admin-1' : 'usr-member-1');
  };

  const logout = () => {
    setCurrentUserId(null);
  };

  const updateUserRoleOrTier = (
    userId: string,
    updates: Partial<Pick<UserProfile, 'role' | 'tier' | 'status'>>
  ) => {
    setUsers((prev) => prev.map((u) => (u.id === userId ? { ...u, ...updates } : u)));
  };

  const updateCurrentProfile = (
    updates: Partial<
      Pick<
        UserProfile,
        'name' | 'handle' | 'email' | 'bio' | 'specialty' | 'country' | 'preferredLanguage' | 'experience'
      >
    >
  ) => {
    if (!currentUserId) return;
    setUsers((prev) => prev.map((u) => (u.id === currentUserId ? { ...u, ...updates } : u)));
  };

  const toggleNotification = (
    key: 'sessionAlerts' | 'killzoneAlerts' | 'communityMentions' | 'riskRuleAlerts'
  ) => {
    setNotifications((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const createRoom = (room: Omit<ChatRoom, 'id' | 'memberCount'>) => {
    setRooms((prev) => [
      ...prev,
      { ...room, id: `room-${Date.now()}`, memberCount: 1 },
    ]);
  };

  const deleteRoom = (roomId: string) => {
    setRooms((prev) => prev.filter((r) => r.id !== roomId));
  };

  const sendRoomMessage = (
    roomId: string,
    content: string,
    replyTo?: ChatMessage['replyTo']
  ) => {
    if (!currentUser || !content.trim()) return;
    const newMsg: ChatMessage = {
      id: `msg-${Date.now()}`,
      roomId,
      senderId: currentUser.id,
      senderName: currentUser.name,
      senderHandle: currentUser.handle,
      senderTier: currentUser.tier,
      senderRole: currentUser.role,
      content: content.trim(),
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      replyTo,
      reactions: [],
    };
    setMessages((prev) => [...prev, newMsg]);
  };

  const editMessage = (messageId: string, newContent: string) => {
    if (!newContent.trim()) return;
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId ? { ...m, content: newContent.trim(), edited: true } : m
      )
    );
  };

  const toggleReaction = (messageId: string, emoji: string) => {
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id !== messageId) return m;
        const existing = m.reactions.find((r) => r.emoji === emoji);
        if (!existing) {
          return {
            ...m,
            reactions: [...m.reactions, { emoji, count: 1, userReacted: true }],
          };
        }
        return {
          ...m,
          reactions: m.reactions
            .map((r) =>
              r.emoji === emoji
                ? {
                    ...r,
                    count: r.userReacted ? r.count - 1 : r.count + 1,
                    userReacted: !r.userReacted,
                  }
                : r
            )
            .filter((r) => r.count > 0),
        };
      })
    );
  };

  const deleteMessage = (messageId: string) => {
    setMessages((prev) => prev.filter((m) => m.id !== messageId));
  };

  const togglePinMessage = (messageId: string) => {
    setMessages((prev) =>
      prev.map((m) => (m.id === messageId ? { ...m, pinned: !m.pinned } : m))
    );
  };

  const sendDirectMessage = (peerId: string, content: string) => {
    if (!currentUser || !content.trim()) return;
    setDirectMessages((prev) => [
      ...prev,
      {
        id: `dm-${Date.now()}`,
        peerId,
        senderId: currentUser.id,
        content: content.trim(),
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
    ]);
  };

  const addSession = (session: Omit<LiveSession, 'id'>) => {
    setSessions((prev) => [{ ...session, id: `ses-${Date.now()}` }, ...prev]);
    void persistAdminSession(session);
  };

  const updateSessionStatus = (sessionId: string, status: LiveSession['status']) => {
    setSessions((prev) => prev.map((s) => (s.id === sessionId ? { ...s, status } : s)));
    void persistAdminSessionStatus(sessionId, status);
  };

  const addChallengeConfig = (cfg: Omit<ChallengeConfig, 'id'>) => {
    const newCfg = { ...cfg, id: `chg-${Date.now()}` };
    setChallenges((prev) => [...prev, newCfg]);
    setActiveChallengeId(newCfg.id);
  };

  const addSimulatedTrade = (trade: Omit<SimulatedTrade, 'id'>) => {
    setTrades((prev) => [{ ...trade, id: `trd-${Date.now()}` }, ...prev]);
  };

  const deleteSimulatedTrade = (tradeId: string) => {
    setTrades((prev) => prev.filter((t) => t.id !== tradeId));
  };

  const toggleLessonComplete = (courseId: string, lessonId: string) => {
    setCourses((prev) =>
      prev.map((c) => {
        if (c.id !== courseId) return c;
        return {
          ...c,
          lessons: c.lessons.map((l) =>
            l.id === lessonId ? { ...l, completed: !l.completed } : l
          ),
        };
      })
    );
  };

  const addCourse = (course: Omit<Course, 'id'>) => {
    setCourses((prev) => [{ ...course, id: `crs-${Date.now()}` }, ...prev]);
  };

  const deleteCourse = (courseId: string) => {
    setCourses((prev) => prev.filter((c) => c.id !== courseId));
  };

  const addAnnouncement = (ann: Omit<Announcement, 'id' | 'createdAt'>) => {
    setAnnouncements((prev) => [
      { ...ann, id: `ann-${Date.now()}`, createdAt: 'Just now' },
      ...prev,
    ]);
  };

  const deleteAnnouncement = (id: string) => {
    setAnnouncements((prev) => prev.filter((a) => a.id !== id));
  };

  const updatePlanPrice = (tier: MembershipTier, monthlyUSD: number, monthlyINR: number) => {
    setPlans((prev) =>
      prev.map((p) => (p.tier === tier ? { ...p, monthlyUSD, monthlyINR } : p))
    );
  };

  const submitTicket = (ticket: Omit<SupportTicket, 'id' | 'status' | 'createdAt'>) => {
    setTickets((prev) => [
      {
        ...ticket,
        id: `tkt-${Date.now().toString().slice(-4)}`,
        status: 'Open',
        createdAt: new Date().toISOString().slice(0, 10),
      },
      ...prev,
    ]);
  };

  const updateTicketStatus = (ticketId: string, status: SupportTicket['status']) => {
    setTickets((prev) => prev.map((t) => (t.id === ticketId ? { ...t, status } : t)));
  };

  return (
    <PlatformContext.Provider
      value={{
        currentUser,
        role,
        loginWithCredentials,
        loginAsDemoRole,
        logout,
        users,
        updateUserRoleOrTier,
        updateCurrentProfile,
        notifications,
        toggleNotification,
        rooms,
        createRoom,
        deleteRoom,
        messages,
        sendRoomMessage,
        editMessage,
        toggleReaction,
        deleteMessage,
        togglePinMessage,
        directMessages,
        sendDirectMessage,
        sessions,
        addSession,
        updateSessionStatus,
        challenges,
        activeChallengeId,
        setActiveChallengeId,
        addChallengeConfig,
        trades,
        addSimulatedTrade,
        deleteSimulatedTrade,
        courses,
        toggleLessonComplete,
        addCourse,
        deleteCourse,
        announcements,
        addAnnouncement,
        deleteAnnouncement,
        plans,
        updatePlanPrice,
        tickets,
        submitTicket,
        updateTicketStatus,
      }}
    >
      {children}
    </PlatformContext.Provider>
  );
};

export function usePlatform() {
  const ctx = useContext(PlatformContext);
  if (!ctx) throw new Error('usePlatform must be used within PlatformProvider');
  return ctx;
}
