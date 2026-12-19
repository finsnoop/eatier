import { io } from 'socket.io-client';
import { Injectable, signal } from '@angular/core';
import { environment } from '../../../environments/environment';

export interface TypingUser {
  userId: string;
  conversationId: string;
}

@Injectable({
  providedIn: 'root'
})
export class WebSocketService {
  private socket: any = null;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 5;
  private room?: string;

  connected = signal<boolean>(false);
  typingUsers = signal<Map<string, TypingUser[]>>(new Map());

  connect(): void {
    // Authenticated by the httpOnly access_token cookie sent with the handshake
    if (this.socket || !localStorage.getItem('itiyum_user')) return;
    const origin = new URL(environment.apiUrl, location.origin).origin;
    this.socket = io(origin, {
      path: '/api/socket.io/',
      withCredentials: true,
      reconnectionAttempts: this.maxReconnectAttempts
    });
    this.setupEventListeners();
  }

  disconnect(): void {
    if (this.socket) {
      this.room = undefined;
      this.socket.removeAllListeners();
      this.typingUsers.set(new Map());
      this.socket.disconnect();
      this.socket = null;
      this.connected.set(false);
    }
  }

  /**
   * Setup event listeners
   */
  private setupEventListeners(): void {
    if (!this.socket) return;

    this.socket.on('connect', () => {
      console.log('✅ WebSocket connected');
      this.connected.set(true);
      if (this.room) this.socket.emit('join:conversation', this.room);
      this.reconnectAttempts = 0;
    });

    this.socket.on('disconnect', (reason: string) => {
      console.log('❌ WebSocket disconnected:', reason);
      this.connected.set(false);
    });

    this.socket.on('connect_error', (error: Error) => {
      console.error('WebSocket connection error:', error);
      this.reconnectAttempts++;
      
      if (this.reconnectAttempts >= this.maxReconnectAttempts) {
        console.error('Max reconnection attempts reached');
        this.disconnect();
      }
    });

    // Typing indicators
    this.socket.on('user:typing', (data: TypingUser) => {
      this.addTypingUser(data.conversationId, data);
    });

    this.socket.on('user:stopped-typing', (data: TypingUser) => {
      this.removeTypingUser(data.conversationId, data.userId);
    });
  }

  /**
   * Join a conversation room
   */
  joinConversation(conversationId: string): void {
    this.room = conversationId;
    if (this.socket?.connected) this.socket.emit('join:conversation', conversationId);
  }

  /**
   * Leave a conversation room
   */
  leaveConversation(conversationId: string): void {
    if (this.room === conversationId) this.room = undefined;
    this.socket?.emit('leave:conversation', conversationId);
  }

  /**
   * Emit typing start
   */
  startTyping(conversationId: string): void {
    this.socket?.emit('typing:start', conversationId);
  }

  /**
   * Emit typing stop
   */
  stopTyping(conversationId: string): void {
    this.socket?.emit('typing:stop', conversationId);
  }

  /**
   * Update presence status
   */
  updatePresence(status: 'online' | 'away' | 'offline' | 'busy'): void {
    this.socket?.emit('presence:update', status);
  }

  /**
   * Listen for new messages
   */
  onNewMessage(callback: (message: any) => void): void {
    this.socket?.on('message:new', callback);
  }

  /**
   * Listen for pokes
   */
  onPoke(callback: (poke: any) => void): void {
    this.socket?.on('poke:received', callback);
  }

  /**
   * Listen for presence changes
   */
  onPresenceChange(callback: (data: { userId: string; status: string }) => void): void {
    this.socket?.on('presence:changed', callback);
  }

  /**
   * Listen for message reactions
   */
  onMessageReaction(callback: (data: { messageId: string; reaction: any }) => void): void {
    this.socket?.on('message:reaction', callback);
  }

  /**
   * Add typing user to conversation
   */
  private addTypingUser(conversationId: string, user: TypingUser): void {
    const current = this.typingUsers();
    const users = current.get(conversationId) || [];
    
    if (!users.find(u => u.userId === user.userId)) {
      users.push(user);
      current.set(conversationId, users);
      this.typingUsers.set(new Map(current));
    }
  }

  /**
   * Remove typing user from conversation
   */
  private removeTypingUser(conversationId: string, userId: string): void {
    const current = this.typingUsers();
    const users = current.get(conversationId) || [];
    const filtered = users.filter(u => u.userId !== userId);
    
    current.set(conversationId, filtered);
    this.typingUsers.set(new Map(current));
  }

  /**
   * Get typing users for a conversation
   */
  getTypingUsers(conversationId: string): TypingUser[] {
    return this.typingUsers().get(conversationId) || [];
  }
}

