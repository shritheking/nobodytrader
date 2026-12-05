import React, { useState } from 'react';
import {
  ArrowLeft,
  Bell,
  Edit3,
  Hash,
  Paperclip,
  Pin,
  Reply,
  Search,
  Send,
  ShieldAlert,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { TerminalShell } from '../components/layout/TerminalShell';
import { usePlatform } from '../context/PlatformContext';
import { supabaseStatus } from '../lib/supabase/client';
import type { ChatMessage } from '../types';

export const CommunityPage: React.FC = () => {
  const {
    currentUser,
    role,
    users,
    rooms,
    messages,
    announcements,
    sendRoomMessage,
    editMessage,
    toggleReaction,
    deleteMessage,
    togglePinMessage,
    directMessages,
    sendDirectMessage,
    updateUserRoleOrTier,
  } = usePlatform();

  const [mobileScreen, setMobileScreen] = useState<'list' | 'chat'>('list');
  const [viewMode, setViewMode] = useState<'room' | 'announcements' | 'dm'>('room');
  const [activeRoomId, setActiveRoomId] = useState<string>(rooms[0]?.id ?? '');
  const [activePeerId, setActivePeerId] = useState<string>(
    users.find((u) => u.id !== currentUser?.id)?.id ?? users[0].id
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [draft, setDraft] = useState('');
  const [attachedFile, setAttachedFile] = useState<string | null>(null);
  const [replyingTo, setReplyingTo] = useState<ChatMessage['replyTo'] | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);

  const activeRoom = rooms.find((r) => r.id === activeRoomId) ?? rooms[0];
  const roomMessages = messages
    .filter((m) => m.roomId === activeRoom?.id)
    .filter((m) =>
      searchQuery.trim()
        ? m.content.toLowerCase().includes(searchQuery.toLowerCase()) ||
          m.senderName.toLowerCase().includes(searchQuery.toLowerCase())
        : true
    );

  const peerUser = users.find((u) => u.id === activePeerId);
  const dmThread = directMessages.filter(
    (d) =>
      (d.peerId === activePeerId && d.senderId === currentUser?.id) ||
      d.senderId === activePeerId
  );

  const selectedProfile = users.find((u) => u.id === selectedProfileId);
  const onlineUsers = users.filter((u) => u.online);
  const offlineUsers = users.filter((u) => !u.online);

  const selectChannel = (roomId: string) => {
    setActiveRoomId(roomId);
    setViewMode('room');
    setMobileScreen('chat');
  };

  const selectDM = (peerId: string) => {
    setActivePeerId(peerId);
    setViewMode('dm');
    setMobileScreen('chat');
  };

  const selectAnnouncements = () => {
    setViewMode('announcements');
    setMobileScreen('chat');
  };

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim() && !attachedFile) return;
    const content = attachedFile ? `${draft.trim()} [Attachment: ${attachedFile}]` : draft.trim();
    if (viewMode === 'room' && activeRoom) {
      sendRoomMessage(activeRoom.id, content, replyingTo ?? undefined);
    } else if (viewMode === 'dm' && activePeerId) {
      sendDirectMessage(activePeerId, content);
    }
    setDraft('');
    setAttachedFile(null);
    setReplyingTo(null);
  };

  const handleSaveEdit = (messageId: string) => {
    editMessage(messageId, editDraft);
    setEditingId(null);
    setEditDraft('');
  };

  return (
    <TerminalShell>
      <div className="grid grid-cols-1 lg:grid-cols-12 border border-[#303743] bg-[#171B22] rounded-[4px] overflow-hidden min-h-[640px] w-full max-w-full">
        {/* LEFT SIDEBAR: CHANNEL SELECTION SCREEN ON MOBILE / FIXED SIDEBAR ON DESKTOP */}
        <aside
          className={`${
            mobileScreen === 'list' ? 'flex' : 'hidden lg:flex'
          } min-w-0 lg:col-span-3 lg:border-r border-[#303743] flex-col bg-[#171B22]`}
        >
          <div className="px-3 py-2 border-b border-[#303743] flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#E6EAF0]">
              Community Channels
            </span>
            <span className="text-[10px] font-mono text-[#929BA8]">{supabaseStatus.mode}</span>
          </div>

          <div className="p-2 space-y-3 flex-1 overflow-y-auto">
            <div>
              <p className="px-2 pb-1 text-[10px] font-mono uppercase tracking-wider text-[#929BA8]">
                Information
              </p>
              <button
                onClick={selectAnnouncements}
                className={`w-full px-2.5 py-2 rounded-[3px] text-xs flex items-center gap-2 ${
                  viewMode === 'announcements'
                    ? 'bg-[#2585D6]/20 text-[#E6EAF0]'
                    : 'text-[#929BA8] hover:bg-[#1D222B] hover:text-[#E6EAF0]'
                }`}
              >
                <Bell className="w-3.5 h-3.5 text-[#2585D6]" />
                <span>announcements</span>
              </button>
            </div>

            <div>
              <p className="px-2 pb-1 text-[10px] font-mono uppercase tracking-wider text-[#929BA8]">
                Trading Rooms ({rooms.length})
              </p>
              <div className="space-y-0.5">
                {rooms.map((r) => (
                  <button
                    key={r.id}
                    onClick={() => selectChannel(r.id)}
                    className={`w-full px-2.5 py-2 rounded-[3px] text-xs flex items-center justify-between ${
                      viewMode === 'room' && activeRoom?.id === r.id
                        ? 'bg-[#2585D6]/20 text-[#E6EAF0] font-semibold'
                        : 'text-[#929BA8] hover:bg-[#1D222B] hover:text-[#E6EAF0]'
                    }`}
                  >
                    <span className="flex items-center gap-1.5 truncate">
                      <Hash className="w-3.5 h-3.5 shrink-0 text-[#929BA8]" />
                      <span className="truncate">{r.name}</span>
                    </span>
                    <span className="text-[10px] font-mono text-[#929BA8] shrink-0">{r.category}</span>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <p className="px-2 pb-1 text-[10px] font-mono uppercase tracking-wider text-[#929BA8]">
                Direct Messages
              </p>
              <div className="space-y-0.5">
                {users
                  .filter((u) => u.id !== currentUser?.id)
                  .map((u) => (
                    <button
                      key={u.id}
                      onClick={() => selectDM(u.id)}
                      className={`w-full px-2.5 py-2 rounded-[3px] text-xs flex items-center justify-between ${
                        viewMode === 'dm' && activePeerId === u.id
                          ? 'bg-[#2585D6]/20 text-[#E6EAF0] font-semibold'
                          : 'text-[#929BA8] hover:bg-[#1D222B] hover:text-[#E6EAF0]'
                      }`}
                    >
                      <span className="flex items-center gap-2 truncate">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            u.online ? 'bg-[#26A69A]' : 'bg-[#929BA8]/40'
                          }`}
                        />
                        <span className="truncate">{u.name}</span>
                      </span>
                      <span className="text-[10px] font-mono shrink-0">{u.tier}</span>
                    </button>
                  ))}
              </div>
            </div>
          </div>
        </aside>

        {/* CENTER: CONVERSATION SCREEN */}
        <section
          className={`${
            mobileScreen === 'chat' ? 'flex' : 'hidden lg:flex'
          } min-w-0 lg:col-span-6 flex-col bg-[#101318]`}
        >
          <div className="px-3 py-2 bg-[#171B22] border-b border-[#303743] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <button
                onClick={() => setMobileScreen('list')}
                className="lg:hidden term-btn-secondary px-2 py-1 text-[11px] shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Channels
              </button>
              <div className="min-w-0">
                {viewMode === 'room' ? (
                  <>
                    <p className="text-xs font-bold text-[#E6EAF0] flex items-center gap-1 truncate">
                      <Hash className="w-3.5 h-3.5 text-[#2585D6] shrink-0" /> {activeRoom?.name}
                    </p>
                    <p className="text-[11px] text-[#929BA8] truncate hidden sm:block">
                      {activeRoom?.description}
                    </p>
                  </>
                ) : viewMode === 'announcements' ? (
                  <p className="text-xs font-bold text-[#E6EAF0]">Platform Announcements</p>
                ) : (
                  <p className="text-xs font-bold text-[#E6EAF0] truncate">
                    DM — {peerUser?.name} ({peerUser?.tier})
                  </p>
                )}
              </div>
            </div>

            {viewMode === 'room' && (
              <div className="relative w-36 sm:w-44">
                <Search className="w-3.5 h-3.5 text-[#929BA8] absolute left-2 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search..."
                  className="term-input pl-7 py-1 text-[11px]"
                />
              </div>
            )}
          </div>

          <div className="flex-1 p-3 space-y-2.5 overflow-y-auto max-h-[520px]">
            {viewMode === 'announcements' &&
              announcements.map((a) => (
                <div key={a.id} className="term-panel p-3 space-y-1">
                  <div className="flex items-center justify-between text-[10px] font-mono text-[#929BA8]">
                    <span className="text-[#2585D6] font-bold">{a.category.toUpperCase()}</span>
                    <span>
                      {a.author} • {a.createdAt}
                    </span>
                  </div>
                  <p className="text-xs font-bold text-[#E6EAF0]">{a.title}</p>
                  <p className="text-xs text-[#929BA8]">{a.body}</p>
                </div>
              ))}

            {viewMode === 'room' &&
              (roomMessages.length === 0 ? (
                <p className="text-xs text-[#929BA8] text-center py-10">
                  No messages match the current filter.
                </p>
              ) : (
                roomMessages.map((m) => {
                  const isMine = m.senderId === currentUser?.id;
                  return (
                    <div
                      key={m.id}
                      className={`p-2.5 rounded-[3px] border ${
                        m.pinned
                          ? 'bg-[#2585D6]/10 border-[#2585D6]/40'
                          : 'bg-[#171B22] border-[#303743]'
                      }`}
                    >
                      {m.replyTo && (
                        <div className="mb-1.5 px-2 py-1 bg-[#101318] border-l-2 border-l-[#2585D6] text-[10px] text-[#929BA8] truncate">
                          Replying to <strong className="text-[#E6EAF0]">{m.replyTo.senderName}</strong>:{' '}
                          {m.replyTo.snippet}
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <button
                            onClick={() => setSelectedProfileId(m.senderId)}
                            className="text-xs font-bold text-[#E6EAF0] hover:text-[#2585D6]"
                          >
                            {m.senderName}
                          </button>
                          <span className="text-[10px] font-mono px-1.5 py-0.5 bg-[#101318] border border-[#303743] text-[#2585D6]">
                            {m.senderRole === 'admin' ? 'OWNER' : m.senderTier}
                          </span>
                          {m.pinned && (
                            <span className="text-[10px] font-mono text-[#26A69A] flex items-center gap-0.5">
                              <Pin className="w-3 h-3" /> PINNED
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] font-mono text-[#929BA8]">
                          {m.timestamp}
                          {m.edited ? ' (edited)' : ''}
                        </span>
                      </div>

                      {editingId === m.id ? (
                        <div className="mt-1.5 flex gap-1.5">
                          <input
                            value={editDraft}
                            onChange={(e) => setEditDraft(e.target.value)}
                            className="term-input flex-1"
                          />
                          <button
                            onClick={() => handleSaveEdit(m.id)}
                            className="term-btn-primary text-[11px]"
                          >
                            Save
                          </button>
                          <button
                            onClick={() => setEditingId(null)}
                            className="term-btn-secondary text-[11px]"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <p className="text-xs text-[#E6EAF0] mt-1 leading-relaxed break-words">
                          {m.content}
                        </p>
                      )}

                      <div className="flex items-center justify-between mt-2 pt-1.5 border-t border-[#303743]/60">
                        <div className="flex items-center gap-1 flex-wrap">
                          {['+1', 'Chart', 'Setup'].map((tag) => {
                            const found = m.reactions.find((r) => r.emoji === tag);
                            return (
                              <button
                                key={tag}
                                onClick={() => toggleReaction(m.id, tag)}
                                className={`px-1.5 py-0.5 rounded-[2px] text-[10px] font-mono border ${
                                  found?.userReacted
                                    ? 'bg-[#2585D6]/20 border-[#2585D6] text-[#E6EAF0]'
                                    : 'bg-[#101318] border-[#303743] text-[#929BA8] hover:text-[#E6EAF0]'
                                }`}
                              >
                                {tag} {found ? `(${found.count})` : ''}
                              </button>
                            );
                          })}
                        </div>

                        <div className="flex items-center gap-1">
                          <button
                            onClick={() =>
                              setReplyingTo({
                                id: m.id,
                                senderName: m.senderName,
                                snippet: m.content.slice(0, 60),
                              })
                            }
                            className="p-1 text-[#929BA8] hover:text-[#E6EAF0]"
                            title="Reply"
                          >
                            <Reply className="w-3.5 h-3.5" />
                          </button>
                          {isMine && (
                            <button
                              onClick={() => {
                                setEditingId(m.id);
                                setEditDraft(m.content);
                              }}
                              className="p-1 text-[#929BA8] hover:text-[#2585D6]"
                              title="Edit message"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {(isMine || role === 'admin') && (
                            <button
                              onClick={() => deleteMessage(m.id)}
                              className="p-1 text-[#929BA8] hover:text-[#EF5350]"
                              title="Delete message"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {role === 'admin' && (
                            <button
                              onClick={() => togglePinMessage(m.id)}
                              className="p-1 text-[#929BA8] hover:text-[#26A69A]"
                              title="Pin message"
                            >
                              <Pin className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              ))}

            {viewMode === 'dm' &&
              (dmThread.length === 0 ? (
                <p className="text-xs text-[#929BA8] text-center py-10">
                  No direct messages with {peerUser?.name} yet.
                </p>
              ) : (
                dmThread.map((d) => {
                  const isMe = d.senderId === currentUser?.id;
                  return (
                    <div
                      key={d.id}
                      className={`p-2.5 rounded-[3px] border max-w-[85%] text-xs ${
                        isMe
                          ? 'ml-auto bg-[#2585D6]/15 border-[#2585D6]/50'
                          : 'bg-[#171B22] border-[#303743]'
                      }`}
                    >
                      <p className="text-[#E6EAF0] break-words">{d.content}</p>
                      <p className="text-[10px] font-mono text-[#929BA8] mt-1">{d.timestamp}</p>
                    </div>
                  );
                })
              ))}
          </div>

          {viewMode !== 'announcements' && (
            <form onSubmit={handleSend} className="p-2.5 bg-[#171B22] border-t border-[#303743] space-y-1.5">
              {replyingTo && (
                <div className="px-2 py-1 bg-[#101318] border border-[#303743] rounded-[2px] flex items-center justify-between text-[11px]">
                  <span className="text-[#929BA8] truncate">
                    Replying to <strong className="text-[#E6EAF0]">{replyingTo.senderName}</strong>:{' '}
                    {replyingTo.snippet}
                  </span>
                  <button type="button" onClick={() => setReplyingTo(null)} className="text-[#EF5350]">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
              {attachedFile && (
                <div className="px-2 py-1 bg-[#101318] border border-[#303743] rounded-[2px] flex items-center justify-between text-[11px] font-mono">
                  <span className="text-[#2585D6] truncate">Attached: {attachedFile}</span>
                  <button
                    type="button"
                    onClick={() => setAttachedFile(null)}
                    className="text-[#EF5350]"
                  >
                    Remove
                  </button>
                </div>
              )}
              <div className="flex gap-1.5 min-w-0">
                <label
                  className="term-btn-secondary px-2.5 cursor-pointer shrink-0"
                  title="Attach chart image or document"
                >
                  <Paperclip className="w-3.5 h-3.5" />
                  <input
                    type="file"
                    accept="image/*,.pdf,.doc,.docx,.xlsx,.csv"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) setAttachedFile(f.name);
                    }}
                  />
                </label>
                <input
                  type="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  disabled={currentUser?.status === 'muted'}
                  placeholder={
                    currentUser?.status === 'muted'
                      ? 'Account muted by moderator'
                      : viewMode === 'room'
                      ? `Message #${activeRoom?.slug}...`
                      : `Message ${peerUser?.name}...`
                  }
                  className="term-input min-w-0 flex-1"
                />
                <button
                  type="submit"
                  disabled={currentUser?.status === 'muted'}
                  className="term-btn-primary px-3 shrink-0"
                >
                  <Send className="w-3.5 h-3.5" />
                </button>
              </div>
            </form>
          )}
        </section>

        {/* RIGHT SIDEBAR: MEMBER INFO & ONLINE/OFFLINE ROSTER (DESKTOP) */}
        <aside className="hidden lg:block min-w-0 lg:col-span-3 border-l border-[#303743] bg-[#171B22] p-3 space-y-4">
          <div>
            <p className="text-[10px] font-mono uppercase tracking-wider text-[#929BA8] flex items-center gap-1.5 mb-2">
              <Users className="w-3.5 h-3.5 text-[#26A69A]" /> Online — {onlineUsers.length}
            </p>
            <div className="space-y-1">
              {onlineUsers.map((u) => (
                <button
                  key={u.id}
                  onClick={() => setSelectedProfileId(u.id)}
                  className="w-full px-2 py-1.5 rounded-[3px] bg-[#101318] border border-[#303743] hover:border-[#2585D6] flex items-center justify-between text-left"
                >
                  <span className="text-xs font-medium text-[#E6EAF0] truncate">{u.name}</span>
                  <span className="text-[10px] font-mono text-[#2585D6]">
                    {u.role === 'admin' ? 'OWNER' : u.tier}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <p className="text-[10px] font-mono uppercase tracking-wider text-[#929BA8] mb-2">
              Offline — {offlineUsers.length}
            </p>
            <div className="space-y-1">
              {offlineUsers.map((u) => (
                <button
                  key={u.id}
                  onClick={() => setSelectedProfileId(u.id)}
                  className="w-full px-2 py-1.5 rounded-[3px] bg-[#101318]/60 border border-[#303743]/60 flex items-center justify-between text-left opacity-75"
                >
                  <span className="text-xs text-[#929BA8] truncate">{u.name}</span>
                  <span className="text-[10px] font-mono text-[#929BA8]">{u.tier}</span>
                </button>
              ))}
            </div>
          </div>

          {selectedProfile && (
            <div className="term-panel p-3 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#E6EAF0]">{selectedProfile.name}</span>
                <span className="text-[10px] font-mono text-[#929BA8]">
                  {selectedProfile.handle}
                </span>
              </div>
              <p className="text-[11px] text-[#929BA8]">{selectedProfile.bio}</p>
              <p className="text-[10px] font-mono text-[#2585D6]">
                {selectedProfile.specialty} • {selectedProfile.preferredLanguage}
              </p>
              {role === 'admin' && selectedProfile.role !== 'admin' && (
                <button
                  onClick={() =>
                    updateUserRoleOrTier(selectedProfile.id, {
                      status: selectedProfile.status === 'muted' ? 'active' : 'muted',
                    })
                  }
                  className="w-full mt-1.5 px-2 py-1 rounded-[3px] text-[11px] font-mono bg-[#EF5350]/15 text-[#EF5350] border border-[#EF5350]/40 flex items-center justify-center gap-1"
                >
                  <ShieldAlert className="w-3 h-3" />
                  {selectedProfile.status === 'muted' ? 'Unmute Member' : 'Mute Member'}
                </button>
              )}
            </div>
          )}
        </aside>
      </div>
    </TerminalShell>
  );
};
