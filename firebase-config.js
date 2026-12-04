// ControlGastos — configuración de Firebase (proyecto "ControlGastos", plan Spark).
//
// La configuración de Firebase es pública por diseño (igual que en FacturaIA):
// va en el repo y la app web la necesita para conectarse. Lo que NUNCA va
// en el repo son contraseñas o llaves de otros servicios.
// Proyecto: controlgastos-2e1f5. La databaseURL no venía en el snippet de
// Firebase; se agregó como https://controlgastos-2e1f5-default-rtdb.firebaseio.com
// (confirmada por la captura de Victor).
window.FIREBASE_CONFIG = {
  apiKey: "AIzaSyAmRD68pBL8dohzJD6S53Waiy7L1m_TctQ",
  authDomain: "controlgastos-2e1f5.firebaseapp.com",
  databaseURL: "https://controlgastos-2e1f5-default-rtdb.firebaseio.com",
  projectId: "controlgastos-2e1f5",
  storageBucket: "controlgastos-2e1f5.firebasestorage.app",
  messagingSenderId: "812477910664",
  appId: "1:812477910664:web:3c689245427c404756993d",
  measurementId: "G-TRC9GJE03W"
};
