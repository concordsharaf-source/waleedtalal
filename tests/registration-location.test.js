const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Module = require('node:module');

const originalLoad = Module._load;
let orderData = {
  transactionId: '4321',
  phone: '967777123456',
  registrationDevice: { device: 'جوال', location: { source: 'ip', label: 'صنعاء، اليمن' } }
};
let savedOrderUpdate = null;
let savedNotificationUpdate = null;
const orderRef = { id: 'order_registration_123' };
const orderSnapshot = { exists: true, data: () => structuredClone(orderData) };
const database = {
  collection(name) {
    if (name === 'orders') {
      return {
        doc(id) {
          assert.equal(id, orderRef.id);
          return {
            ref: orderRef,
            async get() { return orderSnapshot; },
            async update(value) {
              savedOrderUpdate = value;
              orderData = {
                ...orderData,
                registrationDevice: {
                  ...orderData.registrationDevice,
                  location: value['registrationDevice.location'],
                  locationUpdatedAt: value['registrationDevice.locationUpdatedAt']
                }
              };
            }
          };
        }
      };
    }
    if (name === 'adminNotifications') {
      return {
        doc(id) {
          return {
            async update(value) { savedNotificationUpdate = { id, value }; }
          };
        }
      };
    }
    throw new Error(`Unexpected collection: ${name}`);
  }
};

Module._load = function(request, parent, isMain) {
  if (request === 'firebase-admin/app') {
    return { getApps: () => [{}], initializeApp() {}, cert: value => value };
  }
  if (request === 'firebase-admin/firestore') {
    return {
      getFirestore: () => database,
      FieldValue: { serverTimestamp: () => 'server-timestamp' }
    };
  }
  if (request === '../server/admin-notifications') {
    return { async publishAdminNotification() { return { created: true }; } };
  }
  if (request === '../server/request-device-info') {
    return { describeDevice() { return 'جوال'; }, extractDeviceInfo() { return {}; } };
  }
  return originalLoad.call(this, request, parent, isMain);
};

let handler;
try {
  delete require.cache[require.resolve('../api/register-order.js')];
  handler = require('../api/register-order.js');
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
  const location = { latitude: 15.3694, longitude: 44.1911, accuracyMeters: 18.4 };
  const allowedResponse = responseRecorder();
  await handler({
    method: 'POST',
    headers: {},
    body: {
      action: 'save-location',
      orderId: orderRef.id,
      transactionId: '4321',
      phone: '967777123456',
      location
    }
  }, allowedResponse);

  assert.equal(allowedResponse.code, 200);
  assert.equal(allowedResponse.body.saved, true);
  assert.equal(savedOrderUpdate['registrationDevice.location'].source, 'gps');
  assert.equal(savedOrderUpdate['registrationDevice.location'].latitude, 15.3694);
  assert.equal(savedOrderUpdate['registrationDevice.locationUpdatedAt'], 'server-timestamp');
  assert.equal(
    savedNotificationUpdate.id,
    crypto.createHash('sha256').update(`registration:${orderRef.id}`).digest('hex')
  );
  assert.equal(savedNotificationUpdate.value['details.location'].source, 'gps');

  const invalidResponse = responseRecorder();
  await handler({
    method: 'POST',
    headers: {},
    body: {
      action: 'save-location',
      orderId: orderRef.id,
      transactionId: '4321',
      phone: '967777123456',
      location: { latitude: 100, longitude: 44, accuracyMeters: 10 }
    }
  }, invalidResponse);
  assert.equal(invalidResponse.code, 400, 'invalid GPS coordinates must be rejected');

  const mismatchedResponse = responseRecorder();
  await handler({
    method: 'POST',
    headers: {},
    body: {
      action: 'save-location',
      orderId: orderRef.id,
      transactionId: '4321',
      phone: '967777999999',
      location
    }
  }, mismatchedResponse);
  assert.equal(mismatchedResponse.code, 404, 'GPS updates must re-check the registered phone');

  console.log('registration location tests passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
