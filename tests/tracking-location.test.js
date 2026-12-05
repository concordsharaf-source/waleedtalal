const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Module = require('node:module');

const originalLoad = Module._load;
let orderData = {
  transactionId: '1234',
  phone: '967777123456',
  name: 'مستفيد تجريبي',
  trackingLogs: []
};
let publishedNotification = null;
let savedNotificationUpdate = null;
const orderRef = { id: 'order_test_123' };
const orderDocument = {
  id: orderRef.id,
  ref: orderRef,
  data: () => structuredClone(orderData)
};

const database = {
  collection(name) {
    if (name === 'orders') {
      return {
        where() {
          return {
            async get() {
              return { empty: false, docs: [orderDocument] };
            }
          };
        },
        async get() {
          return { docs: [orderDocument] };
        }
      };
    }
    if (name === 'adminNotifications') {
      return {
        doc(id) {
          return {
            async update(value) {
              savedNotificationUpdate = { id, value };
            }
          };
        }
      };
    }
    throw new Error(`Unexpected collection: ${name}`);
  },
  async runTransaction(callback) {
    const transaction = {
      async get() {
        return { exists: true, data: () => structuredClone(orderData) };
      },
      update(_ref, changes) {
        orderData = { ...orderData, ...changes };
      }
    };
    return callback(transaction);
  }
};

Module._load = function(request, parent, isMain) {
  if (request === 'firebase-admin/app') {
    return { getApps: () => [{}], initializeApp() {}, cert: value => value };
  }
  if (request === 'firebase-admin/firestore') {
    return {
      getFirestore: () => database,
      FieldValue: {
        increment: value => value,
        serverTimestamp: () => 'server-timestamp'
      }
    };
  }
  if (request === '../server/admin-notifications') {
    return {
      async publishAdminNotification(value) {
        publishedNotification = value;
        return { created: true };
      }
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

let handler;
try {
  delete require.cache[require.resolve('../api/track-attempt.js')];
  handler = require('../api/track-attempt.js');
} finally {
  Module._load = originalLoad;
}

function responseRecorder() {
  return {
    code: 0,
    body: null,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

(async () => {
  const attemptId = 'attempt_location_12345';
  const lookupResponse = responseRecorder();
  await handler({
    method: 'POST',
    headers: {
      'user-agent': 'Test Browser',
      'x-vercel-ip-city': 'Sana%27a',
      'x-vercel-ip-country-region': 'AM',
      'x-vercel-ip-country': 'YE',
      'x-vercel-ip-timezone': 'Asia%2FRiyadh'
    },
    body: { transactionId: '1234', phone: '967777123456', attemptId }
  }, lookupResponse);

  assert.equal(lookupResponse.code, 200);
  assert.equal(lookupResponse.body.matched, true);
  assert.equal(orderData.trackingLogs[0].location.source, 'ip');
  assert.match(orderData.trackingLogs[0].location.label, /Sana'a/);
  assert.equal(orderData.trackingLogs[0].location.countryCode, 'YE');
  assert.equal(publishedNotification.details.location.source, 'ip');

  const gpsResponse = responseRecorder();
  await handler({
    method: 'POST',
    headers: {},
    body: {
      action: 'save-location',
      transactionId: '1234',
      phone: '967777123456',
      attemptId,
      location: { latitude: 15.3694, longitude: 44.1911, accuracyMeters: 18.4 }
    }
  }, gpsResponse);

  assert.equal(gpsResponse.code, 200);
  assert.equal(gpsResponse.body.saved, true);
  assert.equal(orderData.trackingLogs[0].location.source, 'gps');
  assert.equal(orderData.trackingLogs[0].location.latitude, 15.3694);
  assert.equal(orderData.trackingLogs[0].location.longitude, 44.1911);
  assert.equal(orderData.trackingLogs[0].location.accuracyMeters, 18);
  assert.ok(orderData.trackingLogs[0].locationUpdatedAt);
  assert.equal(
    savedNotificationUpdate.id,
    crypto.createHash('sha256').update(`tracking:${attemptId}`).digest('hex')
  );
  assert.equal(savedNotificationUpdate.value['details.location'].source, 'gps');

  const invalidGpsResponse = responseRecorder();
  await handler({
    method: 'POST',
    headers: {},
    body: {
      action: 'save-location',
      transactionId: '1234',
      phone: '967777123456',
      attemptId,
      location: { latitude: 95, longitude: 44, accuracyMeters: 10 }
    }
  }, invalidGpsResponse);
  assert.equal(invalidGpsResponse.code, 400, 'invalid coordinate ranges must be rejected');

  const wrongPhoneResponse = responseRecorder();
  await handler({
    method: 'POST',
    headers: {},
    body: {
      action: 'save-location',
      transactionId: '1234',
      phone: '967777999999',
      attemptId,
      location: { latitude: 15, longitude: 44, accuracyMeters: 10 }
    }
  }, wrongPhoneResponse);
  assert.equal(wrongPhoneResponse.code, 404, 'location updates must re-verify the transaction and registered phone');

  console.log('tracking location tests passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
