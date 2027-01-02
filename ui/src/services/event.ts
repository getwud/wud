import { ref } from 'vue';
import { url } from './base';
import type { SseConnectionState, SseEvent, SseEventCallback } from '@/types';

class EventService {
    public connectionState = ref<SseConnectionState>('offline');
    public lastEvent = ref<SseEvent | null>(null);
    private eventSource: EventSource | null = null;
    private handlers: Record<string, Array<SseEventCallback<unknown>>> = {};

    constructor() {
        // Service starts offline; connect() must be called explicitly when authenticated
    }

    public connect() {
        if (this.eventSource) {
            return;
        }

        this.connectionState.value = 'reconnecting';
        this.eventSource = new EventSource(url('api/events'), { withCredentials: true });

        this.eventSource.onopen = () => {
            this.connectionState.value = 'connected';
        };

        this.eventSource.onerror = () => {
            this.connectionState.value = 'offline';
            // Browser automatically reconnects EventSource, but we track state
        };

        this.eventSource.onmessage = (e) => {
            if (e.data === ': keepalive') return;
            try {
                const parsed = JSON.parse(e.data) as SseEvent;
                this.lastEvent.value = parsed;
                if (parsed.type && this.handlers[parsed.type]) {
                    this.handlers[parsed.type].forEach(cb => cb(parsed.data));
                }
            } catch {
                // ignore parse errors
            }
        };
    }

    public disconnect() {
        if (this.eventSource) {
            this.eventSource.close();
            this.eventSource = null;
        }
        this.connectionState.value = 'offline';
    }

    public on<T = unknown>(event: string, callback: SseEventCallback<T>) {
        if (!this.handlers[event]) {
            this.handlers[event] = [];
        }
        this.handlers[event].push(callback as SseEventCallback<unknown>);
    }

    public off<T = unknown>(event: string, callback: SseEventCallback<T>) {
        if (this.handlers[event]) {
            this.handlers[event] = this.handlers[event].filter(
                cb => cb !== (callback as SseEventCallback<unknown>),
            );
        }
    }

    public reconnect() {
        this.disconnect();
        this.connect();
    }
}

export const eventService = new EventService();
