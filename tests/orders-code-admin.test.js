const fs = require('fs');
const assert = require('assert');
const Module = require('module');

const page = fs.readFileSync('pages/orders-code-admin.html', 'utf8');
const updateApi = fs.readFileSync('api/admin-notifications.js', 'utf8');

assert(page.includes('Object.keys(order).filter(key => key !== "id"'), 'code view should include every order document field');
assert(page.includes('JSON.stringify(normalized, null, 2)'), 'nested device, tracking and chat data should be shown as readable code');
[
  'registrationDevice', 'registrationKeyHashes', 'trackingLogs',
  'chatMessages', 'chatOnline', 'chatTyping', 'chatLastSeen', 'chatPushTokens'
].forEach(field => assert(page.includes(`${field}:`), `missing code label for ${field}`));
assert(page.includes('const EDITABLE_FIELDS = new Set(['), 'page should explicitly restrict which business fields can be edited');
assert(page.includes('editable="${editable}"'), 'each code field should state whether it can be saved');
assert(page.includes('function parseEditorChanges(source, order)'), 'edited code should be parsed and validated');
assert(page.includes('if (documentId !== order.id)'), 'document ID changes must be rejected');
assert(page.includes('if (!EDITABLE_FIELDS.has(key))'), 'system, tracking, device and chat fields must remain read-only');
assert(page.includes('fetch("/api/admin-notifications"'), 'save button should call the protected administration API');
assert(page.includes('action: "update-order-code"'), 'save request should select the protected order-code update action');
assert(page.includes('Authorization: `Bearer ${token}`'), 'save request should carry the Firebase ID token');
assert(page.includes('const latestSnapshot = await getDoc(orderRef)'), 'page should reload the saved Firestore document');
assert(updateApi.includes('getAuth().verifyIdToken'), 'update API should verify the Firebase ID token');
assert(updateApi.includes('token.uid === ALLOWED_VIEWER_UID'), 'update API should restrict writes to the allowed UID');
assert(updateApi.includes("String(token.email || '').toLowerCase() === ALLOWED_VIEWER_EMAIL"), 'update API should restrict writes to the allowed email');
assert(updateApi.includes("if (key === 'approved')"), 'update API should validate the boolean approval field');
assert(updateApi.includes("field-not-editable"), 'update API should reject system, tracking and chat fields');
assert(updateApi.includes('updatedAt: FieldValue.serverTimestamp()'), 'a real save should timestamp the update');
assert(!page.includes('const draftCodes = new Map()'), 'save must not be a browser-only draft');
assert(!page.includes('draftCodes.set('), 'save must not report success without writing Firestore');
assert(page.includes('user.uid === ALLOWED_UID'), 'write page should remain restricted to the allowed Firebase UID');
assert(page.includes('String(user.email || "").toLowerCase() === ALLOWED_EMAIL'), 'write page should remain restricted to the allowed email');

(async () => {
  const originalLoad = Module._load;
  let savedChanges = null;
  Module._load = function(request, parent, isMain){
    if(request === 'firebase-admin/app') return {
      getApps:() => [{}], initializeApp(){}, cert(value){ return value; }
    };
    if(request === 'firebase-admin/auth') return {
      getAuth:() => ({
        async verifyIdToken(token){
          if(token !== 'valid-code-admin-token') throw new Error('invalid-token');
          return {uid:'8Ni42RlbrGTtgepNdSso3li8nD62', email:'admin@admin.com'};
        }
      })
    };
    if(request === 'firebase-admin/firestore') return {
      FieldValue:{serverTimestamp:() => 'server-time'},
      getFirestore:() => ({
        collection:() => ({
          doc:() => ({
            async get(){ return {exists:true}; },
            async update(value){ savedChanges = value; }
          })
        })
      })
    };
    return originalLoad.call(this, request, parent, isMain);
  };

  let handler;
  try {
    delete require.cache[require.resolve('../api/admin-notifications.js')];
    handler = require('../api/admin-notifications.js');
  } finally {
    Module._load = originalLoad;
  }

  function responseRecorder(){
    return {
      code:0, body:null, headers:{},
      setHeader(name,value){ this.headers[name] = value; },
      status(code){ this.code = code; return this; },
      json(body){ this.body = body; return this; }
    };
  }

  const allowed = responseRecorder();
  await handler({
    method:'POST',
    headers:{authorization:'Bearer valid-code-admin-token'},
    body:{action:'update-order-code', orderId:'order_123', changes:{name:'مستفيد محدث', approved:true}}
  }, allowed);
  assert.equal(allowed.code, 200, 'allowed Firebase administrator should save editable fields');
  assert.equal(savedChanges.name, 'مستفيد محدث');
  assert.equal(savedChanges.approved, true);
  assert.equal(savedChanges.updatedAt, 'server-time');

  const forbiddenField = responseRecorder();
  await handler({
    method:'POST',
    headers:{authorization:'Bearer valid-code-admin-token'},
    body:{action:'update-order-code', orderId:'order_123', changes:{trackingLogs:[]}}
  }, forbiddenField);
  assert.equal(forbiddenField.code, 400, 'tracking and system fields must not be writable');

  const denied = responseRecorder();
  await handler({
    method:'POST',
    headers:{authorization:'Bearer invalid-token'},
    body:{action:'update-order-code', orderId:'order_123', changes:{name:'غير مصرح'}}
  }, denied);
  assert.equal(denied.code, 401, 'invalid Firebase token must not update orders');

  console.log('orders code admin display and persistence tests passed');
})();
