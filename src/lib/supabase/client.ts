/**
 * Supabase Client Configuration Placeholder
 *
 * When ready to connect a live Supabase project:
 * 1. npm install @supabase/supabase-js
 * 2. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to .env.local
 * 3. Replace the stub below with createClient(supabaseUrl, supabaseAnonKey)
 */

export interface SupabaseConfigStatus {
  isConfigured: boolean;
  mode: 'demo-local' | 'supabase-live';
  realtimeChannelsReady: boolean;
}

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const supabaseStatus: SupabaseConfigStatus = {
  isConfigured: Boolean(supabaseUrl && supabaseAnonKey),
  mode: supabaseUrl && supabaseAnonKey ? 'supabase-live' : 'demo-local',
  realtimeChannelsReady: Boolean(supabaseUrl && supabaseAnonKey),
};

export async function subscribeToRoomMessages(
  roomId: string,
  _onInsert: (payload: unknown) => void
): Promise<{ unsubscribe: () => void }> {
  // In production, this subscribes to Supabase Realtime postgres_changes on `chat_messages`
  // filtered by `room_id=eq.${roomId}`.
  void roomId;
  return {
    unsubscribe: () => {
      // Clean up channel subscription
    },
  };
}
