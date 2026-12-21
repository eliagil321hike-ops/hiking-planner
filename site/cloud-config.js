// A2 (D-089): Firebase project of the app (public by design: the protection is firebase/firestore.rules).
// `firebase` stays null until the owner registers the web app (README "Accounts"); then the account button appears.
export const CLOUD = {
  firebase: null,                 // { apiKey, authDomain, projectId, storageBucket, messagingSenderId, appId }
  sdk: '12.19.0',                 // Firebase JS SDK from www.gstatic.com (same version as firebase/package.json)
  maxUsers: 10,                   // keep equal to maxUsers() in firebase/firestore.rules
};
