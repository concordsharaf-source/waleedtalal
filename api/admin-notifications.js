'use strict';

const { getApps, initializeApp, cert } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const { isAdminRequest } = require('../server/admin-auth');

const ALLOWED_VIEWER_UID = '8Ni42RlbrGTtgepNdSso3li8nD62';
const ALLOWED_VIEWER_EMAIL = 'admin@admin.com';
const ORDER_CODE_STRING_FIELDS = {
    name: 180,
    phone: 30,
    email: 180,
    idNumber: 80,
    country: 120,
    type: 120,
    bankName: 180,
    partNumber: 180,
    grantAmount: 120,
    status: 180,
    notes: 6000
};
const ORDER_CODE_REQUIRED_FIELDS = new Set(['name', 'phone', 'country', 'type', 'status']);

function parseServiceAccount() {
    const rawValue = String(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
    if (!rawValue) throw new Error('service-account-not-configured');
    let raw = rawValue;
    if (!raw.startsWith('{')) raw = Buffer.from(raw, 'base64').toString('utf8');
    let account = JSON.parse(raw);
    if (typeof account === 'string') account = JSON.parse(account);
    if (account.private_key) account.private_key = account.private_key.replace(/\\n/g, '\n');
    if (!account.project_id || !account.client_email || !account.private_key) throw new Error('invalid-service-account');
    return account;
}

function initializeAdmin() {
    if (!getApps().length) initializeApp({ credential: cert(parseServiceAccount()) });
}

async function isAuthorizedRequest(request) {
    if (isAdminRequest(request)) return true;
    const authorization = String(request.headers?.authorization || '');
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    if (!match) return false;
    try {
        initializeAdmin();
        const token = await getAuth().verifyIdToken(match[1]);
        return token.uid === ALLOWED_VIEWER_UID &&
            String(token.email || '').toLowerCase() === ALLOWED_VIEWER_EMAIL;
    } catch {
        return false;
    }
}

function parseBody(request) {
    if (request.body && typeof request.body === 'object') return request.body;
    try { return JSON.parse(String(request.body || '{}')); } catch { return {}; }
}

function cleanOrderCodeString(value, maxLength) {
    return String(value ?? '')
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
        .slice(0, maxLength);
}

function validatedOrderCodeChanges(value) {
    const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const keys = Object.keys(input);
    if (!keys.length || keys.length > Object.keys(ORDER_CODE_STRING_FIELDS).length + 1) {
        throw new Error('invalid-order-changes');
    }
    const changes = {};
    keys.forEach(key => {
        if (key === 'approved') {
            if (typeof input[key] !== 'boolean') throw new Error('invalid-approved-value');
            changes.approved = input[key];
            return;
        }
        if (!Object.prototype.hasOwnProperty.call(ORDER_CODE_STRING_FIELDS, key)) {
            throw new Error('field-not-editable');
        }
        const text = cleanOrderCodeString(input[key], ORDER_CODE_STRING_FIELDS[key]);
        if (ORDER_CODE_REQUIRED_FIELDS.has(key) && !text.trim()) throw new Error('required-field-empty');
        changes[key] = text;
    });
    return changes;
}

function timestampToIso(value) {
    if (value && typeof value.toDate === 'function') return value.toDate().toISOString();
    if (value instanceof Date) return value.toISOString();
    return null;
}

function cleanNotificationLocation(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const source = String(value.source || '');
    if (source === 'gps') {
        const latitude = Number(value.latitude);
        const longitude = Number(value.longitude);
        const accuracyMeters = Number(value.accuracyMeters);
        if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
            !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
            !Number.isFinite(accuracyMeters) || accuracyMeters < 0 || accuracyMeters > 100000) return null;
        return {
            source,
            latitude: Math.round(latitude * 100000) / 100000,
            longitude: Math.round(longitude * 100000) / 100000,
            accuracyMeters: Math.round(accuracyMeters),
            label: 'إحداثيات موقع الجهاز',
            capturedAt: String(value.capturedAt || '').slice(0, 40)
        };
    }
    if (source === 'ip') {
        return {
            source,
            label: String(value.label || '').slice(0, 220),
            city: String(value.city || '').slice(0, 100),
            region: String(value.region || '').slice(0, 80),
            countryCode: String(value.countryCode || '').slice(0, 2).toUpperCase(),
            countryName: String(value.countryName || '').slice(0, 80),
            timeZone: String(value.timeZone || '').slice(0, 60)
        };
    }
    if (source === 'unavailable') return { source, label: 'غير متاح' };
    return null;
}

function notificationJson(snapshot) {
    const data = snapshot.data() || {};
    const details = data.details && typeof data.details === 'object' ? data.details : {};
    const detailKeys = [
        'applicantName', 'applicantPhone', 'applicantEmail', 'country', 'requestType',
        'device', 'deviceBrand', 'deviceModel', 'browser', 'os', 'architecture', 'language', 'screen'
    ];
    const safeDetails = Object.fromEntries(detailKeys
        .map(key => [key, String(details[key] || '')])
        .filter(([, value]) => value));
    const location = cleanNotificationLocation(details.location);
    if (location) safeDetails.location = location;
    return {
        id: snapshot.id,
        eventType: String(data.eventType || ''),
        title: String(data.title || ''),
        body: String(data.body || ''),
        url: String(data.url || ''),
        orderId: String(data.orderId || ''),
        transactionId: String(data.transactionId || ''),
        conversationId: String(data.conversationId || ''),
        sourceId: String(data.sourceId || ''),
        details: safeDetails,
        unread: data.unread !== false,
        createdAt: timestampToIso(data.createdAt),
        readAt: timestampToIso(data.readAt)
    };
}

module.exports = async function handler(request, response) {
    response.setHeader('Cache-Control', 'private, no-store, max-age=0');

    if (!await isAuthorizedRequest(request)) {
        return response.status(401).json({ error: 'admin-auth-required' });
    }

    try {
        initializeAdmin();
        const database = getFirestore();
        const collection = database.collection('adminNotifications');

        if (request.method === 'GET') {
            const requestedLimit = Number.parseInt(String(request.query?.limit || '100'), 10);
            const limit = Math.max(1, Math.min(Number.isFinite(requestedLimit) ? requestedLimit : 100, 200));
            const snapshot = await collection.orderBy('createdAt', 'desc').limit(limit).get();
            const notifications = snapshot.docs.map(notificationJson);
            const unreadCount = notifications.reduce((count, item) => count + (item.unread ? 1 : 0), 0);
            return response.status(200).json({ notifications, unreadCount });
        }

        if (request.method === 'POST') {
            const body = parseBody(request);
            if (body.action === 'update-order-code') {
                const orderId = String(body.orderId || '').trim();
                if (!/^[A-Za-z0-9_-]{1,200}$/.test(orderId)) {
                    return response.status(400).json({ error: 'invalid-order-id' });
                }
                let changes;
                try {
                    changes = validatedOrderCodeChanges(body.changes);
                } catch (error) {
                    return response.status(400).json({ error: error.message || 'invalid-order-changes' });
                }
                const orderRef = database.collection('orders').doc(orderId);
                const orderSnapshot = await orderRef.get();
                if (!orderSnapshot.exists) return response.status(404).json({ error: 'order-not-found' });
                await orderRef.update({ ...changes, updatedAt: FieldValue.serverTimestamp() });
                return response.status(200).json({ saved: true, orderId, fields: Object.keys(changes) });
            }

            const action = body.action === 'mark-all-read' ? 'mark-all-read' : 'mark-read';
            let documents = [];
            if (action === 'mark-all-read') {
                const unreadSnapshot = await collection.where('unread', '==', true).limit(500).get();
                documents = unreadSnapshot.docs;
            } else {
                const ids = [...new Set((Array.isArray(body.ids) ? body.ids : [body.id])
                    .map(value => String(value || '').trim())
                    .filter(value => /^[a-f0-9]{64}$/.test(value)))]
                    .slice(0, 200);
                if (!ids.length) return response.status(400).json({ error: 'invalid-notification-ids' });
                documents = ids.map(id => ({ ref: collection.doc(id) }));
            }

            if (documents.length) {
                const batch = database.batch();
                documents.forEach(document => batch.set(document.ref, {
                    unread: false,
                    readAt: FieldValue.serverTimestamp()
                }, { merge: true }));
                await batch.commit();
            }
            return response.status(200).json({ updated: documents.length });
        }

        response.setHeader('Allow', 'GET, POST');
        return response.status(405).json({ error: 'method-not-allowed' });
    } catch (error) {
        console.error('Admin notifications API error', error?.message || error);
        return response.status(500).json({ error: 'admin-notifications-failed' });
    }
};
