export type UserRole = 'visitor' | 'member' | 'admin';

export type MembershipTier = 'Free' | 'Premium' | 'VIP';

export interface UserProfile {
  id: string;
  name: string;
  handle: string;
  email: string;
  role: UserRole;
  tier: MembershipTier;
  status: 'active' | 'suspended' | 'muted';
  online: boolean;
  joinedAt: string;
  avatarInitials: string;
  bio: string;
  specialty: string;
  country: string;
  preferredLanguage: 'English' | 'Tamil' | 'English / Tamil';
  experience?: string;
}

export interface MembershipPlan {
  id: string;
  tier: MembershipTier;
  monthlyUSD: number;
  monthlyINR: number;
  tagline: string;
  badge?: string;
  highlighted?: boolean;
  features: string[];
}

export interface EconomicEvent {
  id: string;
  timeIST: string;
  currency: 'USD' | 'EUR' | 'GBP' | 'JPY' | 'INR' | 'AUD';
  impact: 'High' | 'Medium' | 'Low';
  title: string;
  forecast: string;
  previous: string;
  actual?: string;
}

export interface ChatRoom {
  id: string;
  name: string;
  slug: string;
  description: string;
  category: 'Forex' | 'SMC' | 'ICT' | 'Indian Markets' | 'General';
  memberCount: number;
  isLocked?: boolean;
}

export interface ChatReaction {
  emoji: string;
  count: number;
  userReacted?: boolean;
}

export interface ChatMessage {
  id: string;
  roomId: string;
  senderId: string;
  senderName: string;
  senderHandle: string;
  senderTier: MembershipTier;
  senderRole: UserRole;
  content: string;
  timestamp: string;
  pinned?: boolean;
  flagged?: boolean;
  edited?: boolean;
  replyTo?: {
    id: string;
    senderName: string;
    snippet: string;
  };
  reactions: ChatReaction[];
}

export interface DirectMessage {
  id: string;
  peerId: string;
  senderId: string;
  content: string;
  timestamp: string;
}

export type SessionStatus = 'DEMO_STREAM' | 'UPCOMING' | 'COMPLETED';

export interface LiveSession {
  id: string;
  title: string;
  instructor: string;
  instructorRole: string;
  category: 'London Killzone' | 'NY Open' | 'SMC Breakdown' | 'Indian Markets' | 'Risk & Psychology';
  status: SessionStatus;
  scheduledAt: string;
  durationMinutes: number;
  description: string;
  requiredTier: MembershipTier;
  recordingDuration?: string;
}

export interface ChallengeConfig {
  id: string;
  name: string;
  accountSize: number;
  profitTargetPct: number;
  maxDailyDrawdownPct: number;
  maxOverallDrawdownPct: number;
  minTradingDays: number;
  maxRiskPerTradePct: number;
}

export interface SimulatedTrade {
  id: string;
  challengeId: string;
  pair: string;
  direction: 'BUY' | 'SELL';
  lotSize: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  riskPercent: number;
  pnl: number;
  rrRatio: number;
  setupTag: string;
  session: 'Asia' | 'London' | 'New York' | 'NSE/MCX';
  date: string;
  notes: string;
  ruleViolation?: string;
}

export interface CourseLesson {
  id: string;
  title: string;
  duration: string;
  completed: boolean;
  type: 'video' | 'notes' | 'quiz';
  description?: string;
  resources?: { name: string; size: string }[];
}

export interface Course {
  id: string;
  title: string;
  category: 'Forex Fundamentals' | 'Smart Money Concepts' | 'ICT Concepts' | 'Technical Analysis' | 'Risk Management';
  level: 'Beginner' | 'Intermediate' | 'Advanced';
  language?: 'English' | 'Tamil' | 'English / Tamil';
  instructor: string;
  requiredTier: MembershipTier;
  totalDuration: string;
  description: string;
  lessons: CourseLesson[];
}

export interface Announcement {
  id: string;
  title: string;
  body: string;
  category: 'Platform' | 'Session' | 'Market Alert' | 'Community';
  createdAt: string;
  author: string;
}

export interface SupportTicket {
  id: string;
  userName: string;
  userEmail: string;
  subject: string;
  message: string;
  status: 'Open' | 'In Review' | 'Resolved';
  createdAt: string;
}

export interface AIAnalysisReport {
  generatedAt: string;
  isSimulated: true;
  overallScore: number;
  metrics: {
    discipline: number;
    riskManagement: number;
    winRate: number;
    consistency: number;
    drawdownControl: number;
    riskReward: number;
    tradingFrequency: number;
    ruleAdherence: number;
  };
  strengths: string[];
  weaknesses: string[];
  suggestions: string[];
  weeklySummary: string;
  riskAssessment: string;
  ruleViolationsCount: number;
}
