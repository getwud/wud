import { httpPut } from '../../../http/client';
import NotificationTrigger, {
    type NotificationConfiguration,
    type NotificationPayload,
} from '../NotificationTrigger';

export interface MatrixConfiguration extends NotificationConfiguration {
    url?: string;
    roomid?: string;
    accesstoken?: string;
}

/**
 * Matrix Trigger implementation
 */
class Matrix extends NotificationTrigger {
    public configuration: MatrixConfiguration = {};

    /**
     * Get the Trigger configuration schema.
     */
    getConfigurationSchema() {
        return this.joi.object().keys({
            url: this.joi
                .string()
                .uri({ scheme: ['http', 'https'] })
                .replace(/\/$/, '')
                .required(),
            roomid: this.joi.string().required(),
            accesstoken: this.joi.string().trim().required(),
            disabletitle: this.joi.boolean().default(false),
        });
    }

    /**
     * Sanitize sensitive data
     */
    maskConfiguration(): MatrixConfiguration {
        return {
            ...this.configuration,
            url: Matrix.maskUrl(this.configuration.url),
            accesstoken: Matrix.mask(this.configuration.accesstoken),
        };
    }

    protected sendNotification(payload: NotificationPayload): Promise<unknown> {
        return this.sendMessage(payload.text);
    }

    /**
     * Send message to Matrix room via Client-Server API.
     */
    async sendMessage(text: string): Promise<unknown> {
        const txnId = `wud_${Date.now()}_${Math.random().toString(16).substring(2, 8)}`;
        const encodedRoomId = encodeURIComponent(this.configuration.roomid!);
        const endpoint = `${this.configuration.url}/_matrix/client/v3/rooms/${encodedRoomId}/send/m.room.message/${txnId}`;

        return httpPut(
            endpoint,
            {
                msgtype: 'm.text',
                body: text,
            },
            {
                headers: {
                    Authorization: `Bearer ${this.configuration.accesstoken}`,
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                },
            },
        );
    }
}

export default Matrix;
