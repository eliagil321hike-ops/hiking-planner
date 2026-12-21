// A2 (D-089): Firebase project of the app (public by design: the protection is firebase/firestore.rules).
// `firebase: null` hides the account button (no project).
export const CLOUD = {
  // project topo3d-hiking (Spark plan). No measurementId: the app uses no analytics (site/privacy.html).
  firebase: { apiKey: 'AIzaSyDz4pAGOHIkjQVpMoQ4C3PeVQ1xq0mXV00', authDomain: 'topo3d-hiking.firebaseapp.com', projectId: 'topo3d-hiking', storageBucket: 'topo3d-hiking.firebasestorage.app', messagingSenderId: '657137290883', appId: '1:657137290883:web:58e3c5a17a171877ac15b6' },
  sdk: '12.19.0',                 // Firebase JS SDK from www.gstatic.com (same version as firebase/package.json)
  maxUsers: 10,                   // keep equal to maxUsers() in firebase/firestore.rules
};
