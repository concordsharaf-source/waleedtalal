'use strict';

const { getApps, initializeApp, cert } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

const ALLOWED_UID = '8Ni42RlbrGTtgepNdSso3li8nD62';
const ALLOWED_EMAIL = 'admin@admin.com';
const STRING_FIELDS = {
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
const REQUIRED_FIELDS = new Set(['name', 'phone', 'country', 'type', 'status']);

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
    const authorization = String(request.headers?.authorization || '');
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    if (!match) return false;
    try {
        initializeAdmin();
        const token = await getAuth().verifyIdToken(match[1]);
        return token.uid === ALLOWED_UID && String(token.email || '').toLowerCase() === ALLOWED_EMAIL;
    } catch {
        return false;
    }
}

function parseBody(request) {
    if (request.body && typeof request.body === 'object') return request.body;
    try { return JSON.parse(String(request.body || '{}')); } catch { return {}; }
}

function cleanString(value, maxLength) {
    return String(value ?? '')
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
        .slice(0, maxLength);
}

function validatedChanges(value) {
    const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const keys = Object.keys(input);
    if (!keys.length || keys.length > Object.keys(STRING_FIELDS).length + 1) {
        throw new Error('invalid-order-changes');
    }
    const changes = {};
    keys.forEach(key => {
        if (key === 'approved') {
            if (typeof input[key] !== 'boolean') throw new Error('invalid-approved-value');
            changes.approved = input[key];
            return;
        }
        if (!Object.prototype.hasOwnProperty.call(STRING_FIELDS, key)) throw new Error('field-not-editable');
        const text = cleanString(input[key], STRING_FIELDS[key]);
        if (REQUIRED_FIELDS.has(key) && !text.trim()) throw new Error('required-field-empty');
        changes[key] = text;
    });
    return changes;
}

module.exports = async function handler(request, response) {
    response.setHeader('Cache-Control', 'private, no-store, max-age=0');
    if (request.method !== 'POST') {
        response.setHeader('Allow', 'POST');
        return response.status(405).json({ error: 'method-not-allowed' });
    }
    if (!await isAuthorizedRequest(request)) {
        return response.status(401).json({ error: 'admin-auth-required' });
    }

    const body = parseBody(request);
    const orderId = String(body.orderId || '').trim();
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(orderId)) {
        return response.status(400).json({ error: 'invalid-order-id' });
    }

    let changes;
    try {
        changes = validatedChanges(body.changes);
    } catch (error) {
        return response.status(400).json({ error: error.message || 'invalid-order-changes' });
    }

    try {
        initializeAdmin();
        const orderRef = getFirestore().collection('orders').doc(orderId);
        const snapshot = await orderRef.get();
        if (!snapshot.exists) return response.status(404).json({ error: 'order-not-found' });
        await orderRef.update({ ...changes, updatedAt: FieldValue.serverTimestamp() });
        return response.status(200).json({ saved: true, orderId, fields: Object.keys(changes) });
    } catch (error) {
        console.error('Admin order code update failed', error?.message || error);
        return response.status(500).json({ error: 'order-update-failed' });
    }
};
