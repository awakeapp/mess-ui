import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js';
import { getAuth, sendPasswordResetEmail } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js';
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  collection,
  query,
  where,
  getDocs,
  limit
} from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';

const firebaseConfig = {
  apiKey: 'AIzaSyC__Q5WeSA_vANuryxJTqVplk6NdLWCtZs',
  authDomain: 'messapp-be9e6.firebaseapp.com',
  projectId: 'messapp-be9e6',
  storageBucket: 'messapp-be9e6.firebasestorage.app',
  messagingSenderId: '873591886739',
  appId: '1:873591886739:web:0cc14498a55de08c9b0e66',
  measurementId: 'G-4YB9BGBHQS'
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const STORAGE_KEYS = {
  session: 'mess_ui_session',
  activeNav: 'mess_ui_active_nav',
  savedTokens: 'mess_ui_saved_tokens',
  prefs: 'mess_ui_prefs'
};

const DAYS_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MEALS = [
  { key: 'breakfast', label: 'Breakfast', icon: 'fa-mug-saucer', cutoffHour: 6, cutoffText: '6:00 AM', defaultPts: 1 },
  { key: 'lunch', label: 'Lunch', icon: 'fa-utensils', cutoffHour: 10, cutoffText: '10:00 AM', defaultPts: 2 },
  { key: 'dinner', label: 'Dinner', icon: 'fa-moon', cutoffHour: 16, cutoffText: '4:00 PM', defaultPts: 2 }
];

const state = {
  currentUser: null,
  activeNav: 'home',
  selectedDayStr: '',
  weekBaseDate: new Date(),
  weeklyMenu: {},
  dateConfigs: {},
  guestTokens: {},
  pointRate: 41,
  serverBookings: {},
  draftBookings: {},
  lastSyncedAt: null,
  lastAlertKey: '',
  guestModalTarget: null,
  reportFilter: {
    mode: 'cycle',
    cycleOffset: 0,
    startDate: '',
    endDate: '',
    sortBy: 'date_desc'
  },
  calendarState: {
    viewYear: new Date().getFullYear(),
    viewMonth: new Date().getMonth(),
    draftStart: '',
    draftEnd: ''
  },
  prefs: {
    soundAlerts: true
  }
};

// ---------------- Utility Helpers ----------------

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function cleanDishName(itemText) {
  return String(itemText || '').replace(/\s*\(\s*\d+(?:\.\d+)?\s*\)\s*$/g, '').trim();
}

function formatMealPrice(points) {
  const amt = (parseFloat(points) || 0) * (state.pointRate || 41);
  return Number.isInteger(amt) ? `₹${amt}` : `₹${amt.toFixed(2)}`;
}

function renderStyledText(str) {
  const safe = escapeHtml(str);
  return /[\u0D00-\u0D7F]/.test(safe) ? `<span class="ml-text">${safe}</span>` : safe;
}

function getLocalDateString(dateObj = new Date()) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseLocalDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function formatDateDMY(dateStr) {
  if (!dateStr || !dateStr.includes('-')) return dateStr || 'N/A';
  const [y, m, d] = dateStr.split('-');
  return `${d}-${m}-${y}`;
}

function formatDayShortLabel(dateStr) {
  const d = parseLocalDate(dateStr);
  return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
}

function formatTimeShort(isoOrDate) {
  if (!isoOrDate) return '--';
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return '--';
  return d.toLocaleString([], {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function slotKey(dateStr, mealKey) {
  return `${dateStr}_${mealKey}`;
}

function isGuestUser(user = state.currentUser) {
  if (!user) return false;
  const tokenStr = String(user.token || '').toUpperCase();
  const nameStr = String(user.name || '').toUpperCase();
  const guestValues = Object.values(state.guestTokens || {}).map(v => String(v).toUpperCase());
  return nameStr.includes('GUEST') || tokenStr.includes('GUEST') || guestValues.includes(tokenStr);
}

function isMealSlotLocked(dateStr, mealKey) {
  const now = new Date();
  const todayStr = getLocalDateString(now);
  if (dateStr < todayStr) return true;
  if (dateStr > todayStr) return false;

  const mealMeta = MEALS.find(m => m.key === mealKey);
  return mealMeta ? now.getHours() >= mealMeta.cutoffHour : false;
}

function getCutoffLabel(mealKey) {
  const mealMeta = MEALS.find(m => m.key === mealKey);
  return mealMeta ? `${mealMeta.label} cut-off (${mealMeta.cutoffText})` : 'Cut-off time';
}

function getMealConfigForDate(dateStr, mealKey) {
  const dateObj = parseLocalDate(dateStr);
  const dayName = DAYS_FULL[dateObj.getDay()];
  const dateCfg = state.dateConfigs[dateStr] || {};
  const weeklyDay = state.weeklyMenu[dayName] || {};
  const mealDefaults = MEALS.find(m => m.key === mealKey);

  const isHoliday = Boolean(dateCfg.isHoliday);
  const isMealLeave = Boolean(dateCfg.mealLeaves && dateCfg.mealLeaves[mealKey]);
  const item = dateCfg[mealKey]?.item || weeklyDay[mealKey]?.item || `Standard ${mealDefaults.label}`;
  const rawPts = dateCfg[mealKey]?.points ?? weeklyDay[mealKey]?.points ?? mealDefaults.defaultPts;
  const points = parseFloat(rawPts) || 0;

  return { isHoliday, isMealLeave, item, points };
}

function showToast(message, type = 'info') {
  const el = document.getElementById('toast');
  if (!el) return;
  const iconMap = {
    success: 'fa-circle-check',
    error: 'fa-circle-exclamation',
    info: 'fa-circle-info'
  };
  const iconClass = iconMap[type] || iconMap.info;
  el.innerHTML = `<i class="fa-solid ${iconClass} toast-icon"></i><span>${escapeHtml(message)}</span>`;
  el.className = `toast ${type} show`;
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    el.classList.remove('show');
  }, 2600);
}

let modalAutoTimer = null;

function showModal({ title, html, actions, tone = '', icon = '', autoCloseMs = 0 }) {
  clearTimeout(modalAutoTimer);
  const backdrop = document.getElementById('modal-backdrop');
  const iconBadge = document.getElementById('modal-icon-badge');
  const iconEl = document.getElementById('modal-icon-i');

  if (tone && icon) {
    iconBadge.className = `modal-icon-badge ${tone}`;
    iconEl.className = `fa-solid ${icon}`;
    iconBadge.classList.remove('hidden');
  } else {
    iconBadge.classList.add('hidden');
  }

  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-body').innerHTML = html;
  const actionsWrap = document.getElementById('modal-actions');
  actionsWrap.innerHTML = '';

  actions.forEach(act => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn ${act.className || 'btn-dark'}`;
    btn.style.flex = '1';
    btn.textContent = act.label;
    btn.addEventListener('click', () => {
      closeModal();
      if (act.onClick) act.onClick();
    });
    actionsWrap.appendChild(btn);
  });

  const track = document.getElementById('modal-auto-track');
  const bar = document.getElementById('modal-auto-bar');
  if (autoCloseMs > 0) {
    track.classList.remove('hidden');
    bar.style.transition = 'none';
    bar.style.transform = 'scaleX(1)';
    void bar.offsetWidth;
    bar.style.transition = `transform ${autoCloseMs}ms linear`;
    bar.style.transform = 'scaleX(0)';
    modalAutoTimer = setTimeout(() => {
      closeModal();
    }, autoCloseMs);
  } else {
    track.classList.add('hidden');
  }

  backdrop.classList.add('active');
}

function closeModal() {
  clearTimeout(modalAutoTimer);
  document.getElementById('modal-backdrop').classList.remove('active');
}

function showBookingClosedPopup(dateStr, meal, isBooked) {
  const todayStr = getLocalDateString();
  const isPastDay = dateStr < todayStr;
  const reason = isPastDay
    ? `<strong>${escapeHtml(formatDateReadable(dateStr))}</strong> has already passed.`
    : `<strong>${meal.label}</strong> cut-off time (<strong>${meal.cutoffText}</strong>) has passed.`;

  const detail = isBooked
    ? 'Confirmed bookings cannot be cancelled after cut-off.'
    : 'Booking window is closed for this meal.';

  showModal({
    title: "Time's Up — Booking Closed",
    html: `${reason}<br>${detail}`,
    tone: 'locked',
    icon: 'fa-clock',
    autoCloseMs: 4000,
    actions: [{ label: 'OK', className: 'btn-dark' }]
  });
}

function playBeepSound() {
  if (!state.prefs.soundAlerts) return;
  try {
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const playTone = (freq, start, duration) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.2, start);
      gain.gain.exponentialRampToValueAtTime(0.01, start + duration);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(start);
      osc.stop(start + duration);
    };
    const now = audioCtx.currentTime;
    playTone(784, now, 0.25);
    playTone(1046.5, now + 0.3, 0.4);
  } catch (err) {
    console.warn('Audio skipped:', err);
  }
}

// ---------------- Preferences & Saved Tokens ----------------

function loadPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.prefs);
    if (raw) {
      const parsed = JSON.parse(raw);
      state.prefs = { soundAlerts: parsed.soundAlerts !== false };
    }
  } catch (e) {
    console.warn(e);
  }
  applyPrefsToUI();
}

function savePrefs() {
  try {
    localStorage.setItem(STORAGE_KEYS.prefs, JSON.stringify(state.prefs));
  } catch (e) {
    console.warn(e);
  }
  applyPrefsToUI();
}

function applyPrefsToUI() {
  document.body.classList.remove('dark-theme');

  const themeColorMeta = document.getElementById('meta-theme-color');
  if (themeColorMeta) {
    themeColorMeta.setAttribute('content', '#f6f7f9');
  }

  const soundToggle = document.getElementById('toggle-sound-alerts');
  if (soundToggle) soundToggle.classList.toggle('on', Boolean(state.prefs.soundAlerts));
}

function getSavedTokens() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.savedTokens);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function rememberToken(user) {
  if (!user || !user.token) return;
  const list = getSavedTokens().filter(item => String(item.token) !== String(user.token));
  list.unshift({ token: String(user.token), name: user.name || 'Member' });
  try {
    localStorage.setItem(STORAGE_KEYS.savedTokens, JSON.stringify(list.slice(0, 5)));
  } catch (e) {
    console.warn(e);
  }
}

function renderSavedTokenChips() {
  const wrap = document.getElementById('saved-accounts-wrap');
  const container = document.getElementById('saved-account-chips');
  if (!wrap || !container) return;

  const list = getSavedTokens();
  if (!list.length) {
    wrap.classList.add('hidden');
    container.innerHTML = '';
    return;
  }

  wrap.classList.remove('hidden');
  container.innerHTML = '';
  list.forEach(item => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'saved-chip';
    chip.innerHTML = `<span>#${escapeHtml(item.token)}</span> <span style="color:var(--text-muted); font-weight:500;">${escapeHtml(item.name.split(' ')[0])}</span>`;
    chip.addEventListener('click', () => {
      switchAuthTab('login');
      document.getElementById('login-token').value = item.token;
      document.getElementById('login-password').focus();
    });
    container.appendChild(chip);
  });
}

// ---------------- Auth Logic ----------------

function switchAuthTab(tab) {
  const isLogin = tab === 'login';
  document.getElementById('auth-tab-login').classList.toggle('active', isLogin);
  document.getElementById('auth-tab-register').classList.toggle('active', !isLogin);
  document.getElementById('login-form').classList.toggle('hidden', !isLogin);
  document.getElementById('register-form').classList.toggle('hidden', isLogin);
}

async function handleLogin(event) {
  event.preventDefault();
  const id = document.getElementById('login-token').value.trim();
  const pass = document.getElementById('login-password').value.trim();

  if (!id || !pass) {
    showToast('Enter Token Number and Password/Mobile', 'error');
    return;
  }

  const btn = document.getElementById('btn-login-submit');
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Signing In...';

  try {
    const docSnap = await getDoc(doc(db, 'users', id));
    if (!docSnap.exists()) {
      showModal({
        title: 'Login Failed',
        html: 'Invalid Token Number or user not found.',
        actions: [{ label: 'OK' }]
      });
      return;
    }

    const data = docSnap.data();
    const enteredClean = pass.replace(/\D/g, '');
    const savedPhoneClean = String(data.phone || '').replace(/\D/g, '');
    const isPasswordMatch = data.password === pass;
    const isPhoneMatch = Boolean(savedPhoneClean && enteredClean && savedPhoneClean === enteredClean);

    if (!isPasswordMatch && !isPhoneMatch) {
      showModal({
        title: 'Login Failed',
        html: 'Invalid Password or Mobile Number.',
        actions: [{ label: 'Try Again' }]
      });
      return;
    }

    if (data.status === 'pending') {
      showModal({
        title: 'Pending Approval',
        html: 'Your registration is waiting for Admin approval.',
        actions: [{ label: 'OK' }]
      });
      return;
    }

    if (data.status === 'inactive') {
      showModal({
        title: 'Account Suspended',
        html: 'Your account is currently suspended. Contact Admin.',
        actions: [{ label: 'OK' }]
      });
      return;
    }

    const sessionUser = {
      ...data,
      token: data.token || id,
      loggedInAt: new Date().toISOString()
    };

    state.currentUser = sessionUser;
    rememberToken(sessionUser);
    saveSession(sessionUser);
    await enterApp();
    showToast(`Welcome, ${sessionUser.name}`, 'success');
  } catch (err) {
    showModal({
      title: 'Connection Error',
      html: escapeHtml(err.message),
      actions: [{ label: 'OK' }]
    });
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<span>Sign In</span> <i class="fa-solid fa-arrow-right"></i>';
  }
}

async function handleRegister(event) {
  event.preventDefault();
  const name = document.getElementById('reg-name').value.trim().toUpperCase();
  const phone = document.getElementById('reg-phone').value.trim();
  const email = document.getElementById('reg-email').value.trim();
  const category = document.getElementById('reg-category').value;
  const pass = document.getElementById('reg-password').value.trim();
  const passConfirm = document.getElementById('reg-password-confirm').value.trim();

  if (!name || !phone || !email || !pass || !passConfirm) {
    showToast('Please fill all fields', 'error');
    return;
  }
  if (pass !== passConfirm) {
    showToast('Passwords do not match', 'error');
    return;
  }

  const btn = document.getElementById('btn-register-submit');
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Submitting...';

  try {
    const phoneSnap = await getDocs(query(collection(db, 'users'), where('phone', '==', phone), limit(1)));
    if (!phoneSnap.empty) {
      showModal({
        title: 'Already Registered',
        html: 'An account with this mobile number already exists.',
        actions: [{ label: 'OK' }]
      });
      return;
    }

    const emailSnap = await getDocs(query(collection(db, 'users'), where('email', '==', email.toLowerCase()), limit(1)));
    if (!emailSnap.empty) {
      showModal({
        title: 'Already Registered',
        html: 'An account with this email already exists.',
        actions: [{ label: 'OK' }]
      });
      return;
    }

    const tempId = 'temp_' + Date.now();
    await setDoc(doc(db, 'users', tempId), {
      tempId,
      token: '',
      name,
      phone,
      email,
      category,
      password: pass,
      role: 'user',
      status: 'pending',
      createdAt: new Date().toISOString()
    });

    document.getElementById('register-form').reset();
    switchAuthTab('login');
    showModal({
      title: 'Submitted',
      html: 'Registration submitted. Sign in with your Token Number once approved.',
      actions: [{ label: 'OK' }]
    });
  } catch (err) {
    showModal({
      title: 'Error',
      html: escapeHtml(err.message),
      actions: [{ label: 'OK' }]
    });
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<span>Submit Registration</span> <i class="fa-solid fa-check"></i>';
  }
}

async function handleForgotPassword() {
  const email = prompt('Enter your registered Email address:');
  if (!email) return;
  try {
    await sendPasswordResetEmail(auth, email.trim());
    showModal({
      title: 'Reset Sent',
      html: 'Password reset instructions sent to your email.',
      actions: [{ label: 'OK' }]
    });
  } catch (err) {
    showModal({
      title: 'Reset Failed',
      html: escapeHtml(err.message),
      actions: [{ label: 'OK' }]
    });
  }
}

function saveSession(user) {
  try {
    localStorage.setItem(STORAGE_KEYS.session, JSON.stringify(user));
  } catch (e) {
    console.warn(e);
  }
}

function confirmLogout() {
  showModal({
    title: 'Sign Out',
    html: `Sign out of <strong>${escapeHtml(state.currentUser?.name || 'account')}</strong> (#${escapeHtml(state.currentUser?.token || '--')})?`,
    actions: [
      { label: 'Cancel', className: 'btn-soft' },
      { label: 'Sign Out', className: 'btn-danger-soft', onClick: performLogout }
    ]
  });
}

function performLogout() {
  try {
    localStorage.removeItem(STORAGE_KEYS.session);
    localStorage.removeItem(STORAGE_KEYS.activeNav);
  } catch (e) {
    console.warn(e);
  }
  state.currentUser = null;
  state.serverBookings = {};
  state.draftBookings = {};
  document.getElementById('login-password').value = '';
  document.getElementById('app-view').classList.add('hidden');
  document.getElementById('auth-view').classList.remove('hidden');
  renderSavedTokenChips();
  showToast('Signed out', 'info');
}

// ---------------- Firestore Data Loading ----------------

async function refreshAllServerData(showToastFeedback = false) {
  if (!state.currentUser) return;

  try {
    const token = String(state.currentUser.token);
    const [userSnap, menuSnap, rateSnap, guestSnap, dateSnap, bookingsSnap] = await Promise.all([
      getDoc(doc(db, 'users', token)),
      getDoc(doc(db, 'settings', 'weekly_menu')),
      getDoc(doc(db, 'settings', 'point_rate')),
      getDoc(doc(db, 'settings', 'guest_tokens')),
      getDocs(collection(db, 'date_configs')),
      getDocs(query(collection(db, 'bookings'), where('token', '==', state.currentUser.token)))
    ]);

    if (userSnap.exists()) {
      const freshUser = userSnap.data();
      state.currentUser = {
        ...freshUser,
        token: freshUser.token || token,
        loggedInAt: state.currentUser.loggedInAt || new Date().toISOString()
      };
      saveSession(state.currentUser);
    }

    state.weeklyMenu = menuSnap.exists() ? menuSnap.data() : {};
    state.pointRate = rateSnap.exists() && rateSnap.data().rate ? parseFloat(rateSnap.data().rate) || 41 : 41;
    state.guestTokens = guestSnap.exists() ? guestSnap.data() : {};

    const configs = {};
    dateSnap.forEach(d => {
      configs[d.id] = d.data();
    });
    state.dateConfigs = configs;

    const serverMap = {};
    bookingsSnap.forEach(d => {
      const row = d.data();
      if (row.date && row.meal) {
        serverMap[slotKey(row.date, row.meal)] = {
          action: row.action || 'book',
          guests: parseInt(row.guests, 10) || 0,
          remarks: row.remarks || ''
        };
      }
    });

    state.serverBookings = serverMap;
    resetDraftFromServer();
    state.lastSyncedAt = new Date().toISOString();

    renderAllViews();
    if (showToastFeedback) showToast('Synced', 'success');
  } catch (err) {
    console.error('Sync failed:', err);
    showToast(`Sync failed: ${err.message}`, 'error');
  }
}

function resetDraftFromServer() {
  const draft = {};
  Object.entries(state.serverBookings).forEach(([k, val]) => {
    draft[k] = {
      booked: val.action === 'book',
      guests: val.guests || 0,
      remarks: val.remarks || ''
    };
  });
  state.draftBookings = draft;
}

function getSlotState(sourceMap, dateStr, mealKey) {
  const entry = sourceMap[slotKey(dateStr, mealKey)];
  if (!entry) return { booked: false, guests: 0, remarks: '' };
  const booked = 'booked' in entry ? Boolean(entry.booked) : entry.action === 'book';
  return {
    booked,
    guests: entry.guests || 0,
    remarks: entry.remarks || ''
  };
}

// ---------------- Navigation & Shell ----------------

async function enterApp() {
  document.getElementById('auth-view').classList.add('hidden');
  document.getElementById('app-view').classList.remove('hidden');

  state.selectedDayStr = getLocalDateString();
  initDefaultReportDates();
  updateUserHeaderUI();

  const savedNav = localStorage.getItem(STORAGE_KEYS.activeNav) || 'home';
  switchNav(savedNav, false);

  await refreshAllServerData(false);
}

function switchNav(navName, persist = true) {
  const valid = ['home', 'booking', 'report', 'account'];
  const target = valid.includes(navName) ? navName : 'home';
  state.activeNav = target;

  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEYS.activeNav, target);
    } catch (e) {
      console.warn(e);
    }
  }

  document.querySelectorAll('.view-section').forEach(sec => {
    sec.classList.toggle('active', sec.id === `view-${target}`);
  });
  document.querySelectorAll('[data-nav]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.nav === target);
  });

  updateTopPillLabel();

  if (target === 'home') renderHomeView();
  if (target === 'booking') renderBookingView();
  if (target === 'report') renderReportView();
  if (target === 'account') renderAccountView();
}

function updateUserHeaderUI() {
  const user = state.currentUser;
  if (!user) return;
  const initials = (user.name || 'U')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(w => w[0])
    .join('')
    .toUpperCase();
  document.getElementById('header-avatar').textContent = initials || 'U';
}

function updateTopPillLabel() {
  const labelEl = document.getElementById('top-pill-label');
  const prevBtn = document.getElementById('btn-top-prev-day');
  const nextBtn = document.getElementById('btn-top-next-day');
  if (!labelEl) return;

  const showArrows = state.activeNav === 'home' || state.activeNav === 'booking';
  if (prevBtn) prevBtn.classList.toggle('hidden', !showArrows);
  if (nextBtn) nextBtn.classList.toggle('hidden', !showArrows);

  if (state.activeNav === 'home') {
    const todayStr = getLocalDateString();
    labelEl.textContent = state.selectedDayStr === todayStr ? 'Today' : formatDayShortLabel(state.selectedDayStr);
  } else if (state.activeNav === 'booking') {
    const weekDates = getWeekDates(state.weekBaseDate);
    const startLabel = parseLocalDate(weekDates[0]).toLocaleDateString([], { day: 'numeric', month: 'short' });
    const endLabel = parseLocalDate(weekDates[6]).toLocaleDateString([], { day: 'numeric', month: 'short' });
    labelEl.textContent = `${startLabel} – ${endLabel}`;
  } else if (state.activeNav === 'report') {
    labelEl.textContent = 'Reports';
  } else {
    labelEl.textContent = 'Account';
  }
}

function renderAllViews() {
  updateUserHeaderUI();
  updateTopPillLabel();
  renderSpecialNotice();
  renderHomeView();
  renderBookingView();
  renderReportView();
  renderAccountView();
}

function renderSpecialNotice() {
  const todayStr = getLocalDateString();
  const cfg = state.dateConfigs[todayStr];
  let notice = '';
  if (cfg && cfg.notice) {
    notice = cfg.notice;
  } else if (cfg && cfg.isHoliday) {
    notice = 'TODAY MESS LEAVE / HOLIDAY';
  }
  const banner = document.getElementById('special-notice-banner');
  const txt = document.getElementById('special-notice-text');
  if (notice.trim()) {
    txt.innerHTML = renderStyledText(notice);
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }
}

// ---------------- Home View (Week Strip + Dark Hero + Minimal Timeline) ----------------

function getWeekDates(baseDate) {
  const sunday = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() - baseDate.getDay());
  const list = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(sunday);
    d.setDate(sunday.getDate() + i);
    list.push(getLocalDateString(d));
  }
  return list;
}

function renderHomeWeekStrip() {
  const stripEl = document.getElementById('home-week-strip');
  if (!stripEl) return;

  const selectedDateObj = parseLocalDate(state.selectedDayStr || getLocalDateString());
  const weekDates = getWeekDates(selectedDateObj);
  const guestMode = isGuestUser();
  stripEl.innerHTML = '';

  weekDates.forEach(dateStr => {
    const dObj = parseLocalDate(dateStr);
    const dayCfg = state.dateConfigs[dateStr] || {};
    const isHoliday = Boolean(dayCfg.isHoliday);

    let bookedCount = 0;
    MEALS.forEach(m => {
      const slot = getSlotState(state.serverBookings, dateStr, m.key);
      if (guestMode ? slot.booked && slot.guests > 0 : slot.booked) bookedCount += 1;
    });

    let dotClass = '';
    let dotIcon = '<i class="fa-solid fa-minus"></i>';
    if (isHoliday) {
      dotClass = 'holiday';
      dotIcon = '<i class="fa-solid fa-ban"></i>';
    } else if (bookedCount === 3) {
      dotClass = 'full';
      dotIcon = '<i class="fa-solid fa-check"></i>';
    } else if (bookedCount > 0) {
      dotClass = 'partial';
      dotIcon = '<i class="fa-solid fa-check"></i>';
    }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `week-day-pill ${dateStr === state.selectedDayStr ? 'selected' : ''}`;
    btn.innerHTML = `
      <span class="week-day-name">${DAYS_SHORT[dObj.getDay()]}</span>
      <span class="week-day-dot ${dotClass}">${dotIcon}</span>
    `;
    btn.addEventListener('click', () => {
      state.selectedDayStr = dateStr;
      updateTopPillLabel();
      renderHomeView();
    });

    stripEl.appendChild(btn);
  });
}

function createMealRowElement({ dateStr, meal, cfg, slot, locked, isBooked, guestMode, onAction }) {
  const disabled = locked || cfg.isMealLeave;
  const card = document.createElement('div');
  card.className = `ticket-card ${isBooked ? 'is-booked' : ''} ${locked ? 'is-time-crossed' : ''} ${disabled && !isBooked ? 'is-closed-unbooked' : ''}`;

  const [timeNum, ampm] = meal.cutoffText.split(' ');
  const ptsWord = cfg.points === 1 ? 'pt' : 'pts';
  const ptsText = `${cfg.points} ${ptsWord}`;
  const priceText = formatMealPrice(cfg.points);
  const remarksHtml = slot.remarks ? ` • <em>${renderStyledText(slot.remarks)}</em>` : '';

  const metaHtml = cfg.isMealLeave
    ? 'Mess Leave'
    : locked
      ? ptsText
      : `${ptsText} • open until <strong>${meal.cutoffText}</strong>`;

  let pillInner = '';
  let pillClasses = 'ticket-pill-btn';

  if (cfg.isMealLeave) {
    pillClasses += ' closed';
    pillInner = `<i class="fa-solid fa-ban"></i><span>Leave</span>`;
  } else if (locked && !isBooked) {
    pillClasses += ' closed';
    pillInner = `<i class="fa-solid fa-lock"></i><span>Closed</span>`;
  } else if (isBooked) {
    pillClasses += ' booked';
    const label = guestMode ? `${slot.guests} Nos` : 'Booked';
    const lockIcon = locked ? 'fa-lock' : 'fa-lock-open';
    const lockHtml = `<i class="fa-solid ${lockIcon} ticket-lock-sm"></i>`;
    pillInner = `<span class="ticket-check-circle"><i class="fa-solid fa-check"></i></span><span>${label}</span>${lockHtml}`;
  } else {
    const label = guestMode ? '0 Nos' : 'Book';
    pillInner = `<i class="fa-solid fa-plus"></i><span>${label}</span>`;
  }

  card.innerHTML = `
    <div class="ticket-stub">
      <div class="meal-time-icon ${meal.key}">
        <i class="fa-solid ${meal.icon}"></i>
      </div>
      <div class="ticket-stub-time">${timeNum}<br>${ampm}</div>
    </div>
    <div class="ticket-perforation"></div>
    <div class="ticket-body">
      <div>
        <div class="ticket-top-row">
          <span class="ticket-title">${meal.label}</span>
          <span class="ticket-price">${priceText}</span>
        </div>
        <div class="ticket-dish">${renderStyledText(cleanDishName(cfg.item))}${remarksHtml}</div>
      </div>
      <div class="ticket-bottom-row">
        <span class="ticket-meta">${metaHtml}</span>
        <button type="button" class="${pillClasses}" ${disabled ? 'aria-disabled="true"' : ''}>
          ${pillInner}
        </button>
      </div>
    </div>
  `;

  card.querySelector('.ticket-pill-btn').addEventListener('click', () => {
    if (cfg.isMealLeave) {
      showModal({
        title: 'Mess Leave',
        html: `<strong>${meal.label}</strong> is marked as a Mess Leave for ${escapeHtml(formatDateReadable(dateStr))}.`,
        tone: 'warning',
        icon: 'fa-ban',
        autoCloseMs: 3500,
        actions: [{ label: 'OK' }]
      });
      return;
    }
    if (isMealSlotLocked(dateStr, meal.key)) {
      showBookingClosedPopup(dateStr, meal, isBooked);
      renderAllViews();
      return;
    }
    onAction();
  });

  return card;
}

function renderHomeView() {
  const user = state.currentUser;
  if (!user) return;
  if (!state.selectedDayStr) state.selectedDayStr = getLocalDateString();

  renderHomeWeekStrip();

  const todayStr = getLocalDateString();
  const activeDateStr = state.selectedDayStr;
  const activeDateObj = parseLocalDate(activeDateStr);
  const guestMode = isGuestUser();

  const cycleRange = getBillingCycleRange(0);
  const cycleTotals = computeReportSummary(cycleRange.start, cycleRange.end);
  document.getElementById('hero-token-num').textContent = `#${state.currentUser?.token || '--'}`;
  document.getElementById('hero-user-name').textContent = state.currentUser?.name || 'Member';
  document.getElementById('hero-cycle-label').textContent = cycleRange.label;
  document.getElementById('hero-cycle-billed').textContent = `₹${cycleTotals.usedAmount.toFixed(0)}`;
  document.getElementById('hero-cycle-pts').textContent = `${cycleTotals.usedPoints} Pts`;

  document.getElementById('home-entries-heading').textContent =
    activeDateStr === todayStr ? "Today's Meals" : `${DAYS_FULL[activeDateObj.getDay()]}'s Meals`;
  const dayWeekday = activeDateObj.toLocaleDateString('en-US', { weekday: 'long' });
  const dayDateMonth = activeDateObj.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
  document.getElementById('home-entries-date').textContent = `${dayWeekday}, ${dayDateMonth}`;

  const dayCfg = state.dateConfigs[activeDateStr] || {};
  let dayPossiblePts = 0;
  let dayBookedPts = 0;

  MEALS.forEach(m => {
    const cfg = getMealConfigForDate(activeDateStr, m.key);
    const slot = getSlotState(state.serverBookings, activeDateStr, m.key);
    const isBooked = guestMode ? slot.booked && slot.guests > 0 : slot.booked;
    const segEl = document.getElementById(`seg-${m.key}`);
    if (segEl) segEl.classList.toggle('active', Boolean(isBooked && !dayCfg.isHoliday));

    if (!dayCfg.isHoliday && !cfg.isMealLeave) {
      dayPossiblePts += cfg.points;
      if (isBooked) {
        const portions = guestMode ? (slot.guests || 1) : (1 + (slot.guests || 0));
        dayBookedPts += cfg.points * portions;
      }
    }
  });

  const dayBookedAmt = dayBookedPts * (state.pointRate || 41);
  const pct = dayPossiblePts > 0 ? Math.min(1, dayBookedPts / dayPossiblePts) : 0;
  const ringCircumference = 163.36;

  document.getElementById('ring-booked-pts').textContent = String(dayBookedPts);
  document.getElementById('ring-total-pts').textContent = `of ${dayPossiblePts} pts`;
  document.getElementById('home-ring-arc').style.strokeDashoffset = (ringCircumference * (1 - pct)).toFixed(2);
  document.getElementById('home-booked-caption').textContent =
    activeDateStr === todayStr ? 'Booked today' : `Booked ${DAYS_SHORT[activeDateObj.getDay()]}`;
  document.getElementById('home-booked-amount').textContent = `₹${dayBookedAmt.toFixed(2)}`;

  const listEl = document.getElementById('home-timeline-list');
  listEl.innerHTML = '';

  if (dayCfg.isHoliday) {
    listEl.innerHTML = '<div class="holiday-box"><i class="fa-solid fa-ban"></i> Mess Holiday / Leave</div>';
    return;
  }

  MEALS.forEach(meal => {
    const cfg = getMealConfigForDate(activeDateStr, meal.key);
    const locked = isMealSlotLocked(activeDateStr, meal.key);
    const slot = getSlotState(state.serverBookings, activeDateStr, meal.key);
    const isBooked = guestMode ? slot.booked && slot.guests > 0 : slot.booked;

    const itemEl = createMealRowElement({
      dateStr: activeDateStr,
      meal,
      cfg,
      slot,
      locked,
      isBooked,
      guestMode,
      onAction: () => {
        if (guestMode) {
          openGuestModal(activeDateStr, meal.key, true);
        } else {
          quickToggleMeal(activeDateStr, meal.key, !isBooked);
        }
      }
    });

    listEl.appendChild(itemEl);
  });
}

async function quickToggleMeal(dateStr, mealKey, shouldBook) {
  if (isMealSlotLocked(dateStr, mealKey)) {
    showToast(`${getCutoffLabel(mealKey)} passed — locked`, 'error');
    renderAllViews();
    return;
  }
  try {
    await writeSingleSlotToFirestore(dateStr, mealKey, shouldBook, 0, '');
    await refreshAllServerData(false);
    showToast(shouldBook ? `${mealKey.toUpperCase()} booked` : `${mealKey.toUpperCase()} cancelled`, 'success');
  } catch (err) {
    showToast(`Failed: ${err.message}`, 'error');
  }
}

// ---------------- Firestore Booking Write Helper ----------------

async function writeSingleSlotToFirestore(dateStr, mealKey, isBooked, guests = 0, remarks = '') {
  const user = state.currentUser;
  if (!user) return;
  if (isMealSlotLocked(dateStr, mealKey)) {
    throw new Error(`${getCutoffLabel(mealKey)} has passed`);
  }
  const docId = `${user.token}_${dateStr}_${mealKey}`;
  const ref = doc(db, 'bookings', docId);

  if (isBooked) {
    await setDoc(ref, {
      token: user.token,
      name: user.name,
      category: user.category || 'OTHER',
      date: dateStr,
      meal: mealKey,
      action: 'book',
      guests: parseInt(guests, 10) || 0,
      remarks: remarks || '',
      timestamp: new Date().toISOString()
    });
  } else {
    try {
      await deleteDoc(ref);
    } catch (e) {
      console.warn('Delete skipped:', e);
    }
  }
}

// ---------------- Weekly Booking View ----------------

function renderBookingView() {
  if (!state.currentUser) return;
  const container = document.getElementById('booking-days-container');
  if (!container) return;

  const weekDates = getWeekDates(state.weekBaseDate);
  updateTopPillLabel();

  const todayStr = getLocalDateString();
  const guestMode = isGuestUser();
  container.innerHTML = '';

  weekDates.forEach(dateStr => {
    const dObj = parseLocalDate(dateStr);
    const dayIdx = dObj.getDay();
    const dateCfg = state.dateConfigs[dateStr] || {};
    const isHoliday = Boolean(dateCfg.isHoliday);

    const card = document.createElement('div');
    card.className = 'minimal-card';

    const header = `
      <div class="day-card-header">
        <div class="day-card-title">
          <span>${DAYS_FULL[dayIdx]}</span>
          ${dateStr === todayStr ? '<span class="today-tag">Today</span>' : ''}
        </div>
        <span style="font-size:0.75rem; font-weight:700; color:var(--text-muted);">${formatDateDMY(dateStr)}</span>
      </div>
    `;

    if (isHoliday) {
      card.innerHTML = `${header}<div class="holiday-box"><i class="fa-solid fa-ban"></i> Mess Holiday / Leave</div>`;
      container.appendChild(card);
      return;
    }

    card.innerHTML = `${header}<div class="ticket-list"></div>`;
    const list = card.querySelector('.ticket-list');

    MEALS.forEach(meal => {
      const cfg = getMealConfigForDate(dateStr, meal.key);
      const locked = isMealSlotLocked(dateStr, meal.key);
      const slot = getSlotState(state.draftBookings, dateStr, meal.key);
      const isBooked = guestMode ? slot.booked && slot.guests > 0 : slot.booked;

      const row = createMealRowElement({
        dateStr,
        meal,
        cfg,
        slot,
        locked,
        isBooked,
        guestMode,
        onAction: () => {
          if (guestMode) {
            openGuestModal(dateStr, meal.key, false);
          } else {
            state.draftBookings[slotKey(dateStr, meal.key)] = {
              booked: !isBooked,
              guests: 0,
              remarks: ''
            };
            renderBookingView();
          }
        }
      });

      list.appendChild(row);
    });

    container.appendChild(card);
  });

  updateStickySaveBar();
}

function getChangedSlotsForWeek() {
  const weekDates = getWeekDates(state.weekBaseDate);
  const changed = [];
  const guestMode = isGuestUser();

  weekDates.forEach(dateStr => {
    MEALS.forEach(meal => {
      const cfg = getMealConfigForDate(dateStr, meal.key);
      if (cfg.isHoliday || cfg.isMealLeave || isMealSlotLocked(dateStr, meal.key)) return;

      const server = getSlotState(state.serverBookings, dateStr, meal.key);
      const draft = getSlotState(state.draftBookings, dateStr, meal.key);

      if (guestMode) {
        const sCount = server.booked ? server.guests : 0;
        const dCount = draft.booked ? draft.guests : 0;
        if (sCount !== dCount || (server.remarks || '') !== (draft.remarks || '')) {
          changed.push({ dateStr, mealKey: meal.key, booked: dCount > 0, guests: dCount, remarks: draft.remarks });
        }
      } else if (server.booked !== draft.booked) {
        changed.push({ dateStr, mealKey: meal.key, booked: draft.booked, guests: 0, remarks: '' });
      }
    });
  });

  return changed;
}

function updateStickySaveBar() {
  const changes = getChangedSlotsForWeek();
  const bar = document.getElementById('sticky-save-bar');
  const countEl = document.getElementById('save-bar-count');
  const titleEl = document.getElementById('save-bar-title');
  const subEl = document.getElementById('save-bar-sub');

  if (changes.length === 0) {
    bar.classList.add('hidden');
  } else {
    bar.classList.remove('hidden');
    if (countEl) countEl.textContent = String(changes.length);
    titleEl.textContent = `${changes.length} unsaved`;
    subEl.textContent = 'Save or discard';
  }
}

function discardWeeklyChanges() {
  resetDraftFromServer();
  renderBookingView();
  showToast('Unsaved changes discarded', 'info');
}

function bulkToggleOpenWeek(shouldBook) {
  if (isGuestUser()) {
    showToast('Tap each meal to set guest count', 'info');
    return;
  }
  const weekDates = getWeekDates(state.weekBaseDate);
  weekDates.forEach(dateStr => {
    MEALS.forEach(meal => {
      const cfg = getMealConfigForDate(dateStr, meal.key);
      if (!cfg.isHoliday && !cfg.isMealLeave && !isMealSlotLocked(dateStr, meal.key)) {
        state.draftBookings[slotKey(dateStr, meal.key)] = {
          booked: shouldBook,
          guests: 0,
          remarks: ''
        };
      }
    });
  });
  renderBookingView();
}

async function saveWeeklyChanges() {
  const changes = getChangedSlotsForWeek().filter(c => !isMealSlotLocked(c.dateStr, c.mealKey));
  if (!changes.length) {
    showToast('Selected meals are locked after cut-off', 'error');
    renderBookingView();
    return;
  }

  const btn = document.getElementById('btn-save-bookings');
  btn.disabled = true;
  btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Saving';

  try {
    await Promise.all(
      changes.map(c => writeSingleSlotToFirestore(c.dateStr, c.mealKey, c.booked, c.guests, c.remarks))
    );
    await refreshAllServerData(false);
    showToast(`Saved ${changes.length} change${changes.length > 1 ? 's' : ''}`, 'success');
  } catch (err) {
    showModal({
      title: 'Save Error',
      html: escapeHtml(err.message),
      tone: 'locked',
      icon: 'fa-triangle-exclamation',
      autoCloseMs: 4500,
      actions: [{ label: 'OK' }]
    });
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="fa-solid fa-check"></i> Save';
    updateStickySaveBar();
  }
}

// ---------------- Guest Modal ----------------

function openGuestModal(dateStr, mealKey, immediateSave) {
  const source = immediateSave ? state.serverBookings : state.draftBookings;
  const current = getSlotState(source, dateStr, mealKey);
  state.guestModalTarget = { dateStr, mealKey, immediateSave };

  document.getElementById('guest-modal-title').textContent = `${mealKey.toUpperCase()} Guest`;
  document.getElementById('guest-modal-sub').textContent = formatDateDMY(dateStr);
  document.getElementById('guest-modal-count').value = current.guests > 0 ? String(current.guests) : '';
  document.getElementById('guest-modal-remarks').value = current.remarks || '';
  document.getElementById('guest-modal-backdrop').classList.add('active');
}

function closeGuestModal() {
  document.getElementById('guest-modal-backdrop').classList.remove('active');
  state.guestModalTarget = null;
}

async function applyGuestModal() {
  if (!state.guestModalTarget) return;
  const { dateStr, mealKey, immediateSave } = state.guestModalTarget;
  const count = Math.max(0, parseInt(document.getElementById('guest-modal-count').value, 10) || 0);
  const remarks = document.getElementById('guest-modal-remarks').value.trim();

  closeGuestModal();

  if (immediateSave) {
    try {
      await writeSingleSlotToFirestore(dateStr, mealKey, count > 0, count, remarks);
      await refreshAllServerData(false);
      showToast('Guest booking saved', 'success');
    } catch (err) {
      showToast(`Error: ${err.message}`, 'error');
    }
  } else {
    state.draftBookings[slotKey(dateStr, mealKey)] = {
      booked: count > 0,
      guests: count,
      remarks
    };
    renderBookingView();
  }
}

// ---------------- Reports View ----------------

function getBillingCycleRange(offsetOrType = 0) {
  const offset = offsetOrType === 'prev' ? -1 : offsetOrType === 'current' ? 0 : Number(offsetOrType) || 0;
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  const baseStartMonth = (now.getDate() < 26 ? month - 1 : month) + offset;

  const startObj = new Date(year, baseStartMonth, 26);
  const endObj = new Date(year, baseStartMonth + 1, 25);
  const endMonthShort = endObj.toLocaleDateString([], { month: 'short' });
  const label = endObj.getFullYear() === year
    ? `${endMonthShort} Cycle`
    : `${endMonthShort} '${String(endObj.getFullYear()).slice(-2)}`;

  return {
    offset,
    label,
    start: getLocalDateString(startObj),
    end: getLocalDateString(endObj)
  };
}

function initDefaultReportDates() {
  const { start, end } = getBillingCycleRange(0);
  state.reportFilter = {
    mode: 'cycle',
    cycleOffset: 0,
    startDate: start,
    endDate: end,
    sortBy: state.reportFilter?.sortBy || 'date_desc'
  };
}

function setReportCycle(offset) {
  const safeOffset = Math.min(0, offset);
  const { start, end } = getBillingCycleRange(safeOffset);
  state.reportFilter = {
    ...state.reportFilter,
    mode: 'cycle',
    cycleOffset: safeOffset,
    startDate: start,
    endDate: end
  };
  renderReportView();
}

function getAvailableCycleOffsets() {
  let minOffset = -11;
  const bookingDates = Object.entries(state.serverBookings)
    .filter(([, val]) => val.action === 'book')
    .map(([k]) => k.split('_')[0])
    .sort();

  if (bookingDates.length > 0) {
    const earliest = bookingDates[0];
    while (minOffset > -36) {
      const info = getBillingCycleRange(minOffset);
      if (earliest >= info.start) break;
      minOffset -= 1;
    }
  }

  const offsets = [];
  for (let o = 0; o >= minOffset; o -= 1) {
    offsets.push(o);
  }
  return offsets;
}

function computeReportSummary(startDate, endDate) {
  const byDate = {};
  const guestMode = isGuestUser();

  Object.entries(state.serverBookings).forEach(([key, val]) => {
    if (val.action !== 'book') return;
    const [dateStr, mealKey] = key.split('_');
    if ((startDate && dateStr < startDate) || (endDate && dateStr > endDate)) return;

    if (!byDate[dateStr]) {
      byDate[dateStr] = { date: dateStr, breakfast: null, lunch: null, dinner: null };
    }
    byDate[dateStr][mealKey] = {
      guests: val.guests || 0,
      remarks: val.remarks || '',
      used: isMealSlotLocked(dateStr, mealKey)
    };
  });

  const sortedDates = Object.keys(byDate).sort().reverse();
  let totalPoints = 0;
  let totalMeals = 0;
  let usedPoints = 0;
  let usedMeals = 0;
  let upcomingPoints = 0;
  let upcomingMeals = 0;

  const rows = sortedDates.map(dateStr => {
    const entry = byDate[dateStr];
    let dayPoints = 0;
    let dayUsedPoints = 0;
    let dayUpcomingPoints = 0;
    let maxGuests = 0;
    let hasUsed = false;
    let hasUpcoming = false;

    MEALS.forEach(m => {
      const mealEntry = entry[m.key];
      if (!mealEntry) return;
      totalMeals += 1;
      const cfg = getMealConfigForDate(dateStr, m.key);
      const g = mealEntry.guests || 0;
      if (g > maxGuests) maxGuests = g;
      const portions = guestMode ? (g > 0 ? g : 1) : (1 + g);
      const mealPts = cfg.points * portions;
      dayPoints += mealPts;

      if (mealEntry.used) {
        hasUsed = true;
        usedMeals += 1;
        usedPoints += mealPts;
        dayUsedPoints += mealPts;
      } else {
        hasUpcoming = true;
        upcomingMeals += 1;
        upcomingPoints += mealPts;
        dayUpcomingPoints += mealPts;
      }
    });

    totalPoints += dayPoints;
    return {
      ...entry,
      dayPoints,
      dayUsedPoints,
      dayUpcomingPoints,
      hasUsed,
      hasUpcoming,
      maxGuests
    };
  });

  const rate = state.pointRate || 41;
  return {
    rows,
    totalPoints,
    totalMeals,
    totalAmount: totalPoints * rate,
    usedPoints,
    usedMeals,
    usedAmount: usedPoints * rate,
    upcomingPoints,
    upcomingMeals,
    upcomingAmount: upcomingPoints * rate
  };
}

function formatDateReadable(dateStr) {
  if (!dateStr || !dateStr.includes('-')) return dateStr || '--';
  return parseLocalDate(dateStr).toLocaleDateString([], {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
}

function formatShortMonthRange(startStr, endStr) {
  const s = parseLocalDate(startStr).toLocaleDateString([], { day: 'numeric', month: 'short' });
  const e = parseLocalDate(endStr).toLocaleDateString([], { day: 'numeric', month: 'short' });
  return `${s} – ${e}`;
}

function renderCyclesScrollStrip() {
  const container = document.getElementById('rep-cycles-scroll');
  if (!container) return;
  const { mode, cycleOffset } = state.reportFilter;
  const offsets = getAvailableCycleOffsets();

  container.innerHTML = '';
  offsets.forEach(offset => {
    const info = getBillingCycleRange(offset);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `chip-btn ${mode === 'cycle' && cycleOffset === offset ? 'active' : ''}`;
    btn.textContent = info.label;
    btn.addEventListener('click', () => setReportCycle(offset));
    container.appendChild(btn);
  });
}

function renderReportView() {
  if (!state.currentUser) return;
  const { mode, cycleOffset, startDate, endDate } = state.reportFilter;
  const summary = computeReportSummary(startDate, endDate);

  const rangeText = `${formatDateReadable(startDate)} – ${formatDateReadable(endDate)}`;
  const shortRange = formatShortMonthRange(startDate, endDate);

  let cycleTitle = 'Custom Range';
  if (mode === 'cycle') {
    cycleTitle = getBillingCycleRange(cycleOffset).label;
  }

  document.getElementById('rep-cycle-title').textContent = cycleTitle;
  document.getElementById('rep-cycle-sub').textContent = rangeText;
  document.getElementById('btn-rep-cycle-next').disabled = mode === 'cycle' && cycleOffset >= 0;
  document.getElementById('btn-open-calendar').classList.toggle('active', mode === 'custom');

  renderCyclesScrollStrip();

  document.getElementById('rep-start-display').textContent = formatDateReadable(startDate);
  document.getElementById('rep-end-display').textContent = formatDateReadable(endDate);

  document.getElementById('rep-used-points').textContent = String(summary.usedPoints);
  document.getElementById('rep-used-amount').textContent = `₹${summary.usedAmount.toFixed(2)}`;
  document.getElementById('rep-rate-caption').textContent = `₹${state.pointRate} / pt`;
  document.getElementById('rep-date-range-label').textContent = rangeText;
  document.getElementById('rep-log-range-pill').textContent = shortRange;

  document.getElementById('rep-upcoming-val').textContent = `₹${summary.upcomingAmount.toFixed(2)}`;
  document.getElementById('rep-upcoming-pts').textContent = `${summary.upcomingPoints} Pts`;
  document.getElementById('rep-total-val').textContent = `₹${summary.totalAmount.toFixed(2)}`;
  document.getElementById('rep-total-pts').textContent = `${summary.totalPoints} Pts`;

  const allTimeSummary = computeReportSummary('', '');
  document.getElementById('rep-overall-sub').textContent = `All billed • ${allTimeSummary.usedPoints} Pts`;
  document.getElementById('rep-overall-billed').textContent = `₹${allTimeSummary.usedAmount.toFixed(2)}`;
  document.getElementById('rep-overall-projected').textContent = `Total: ₹${allTimeSummary.totalAmount.toFixed(2)}`;

  const listEl = document.getElementById('report-days-list');
  const sortLabels = {
    date_desc: 'Newest',
    date_asc: 'Oldest',
    amt_desc: 'High → Low',
    amt_asc: 'Low → High'
  };
  const sortBy = state.reportFilter.sortBy || 'date_desc';
  document.getElementById('rep-sort-label').textContent = sortLabels[sortBy] || 'Newest';
  document.querySelectorAll('[data-sort]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.sort === sortBy);
  });

  if (!summary.rows.length) {
    listEl.innerHTML = '<div style="text-align:center; padding:18px; color:var(--text-muted); font-size:0.84rem;">No bookings in this range.</div>';
    return;
  }

  const sortedRows = [...summary.rows].sort((a, b) => {
    if (sortBy === 'date_asc') return a.date.localeCompare(b.date);
    if (sortBy === 'amt_desc') return (b.dayPoints - a.dayPoints) || b.date.localeCompare(a.date);
    if (sortBy === 'amt_asc') return (a.dayPoints - b.dayPoints) || b.date.localeCompare(a.date);
    return b.date.localeCompare(a.date);
  });

  listEl.innerHTML = '';
  sortedRows.forEach(row => {
    const dObj = parseLocalDate(row.date);
    const dayShort = DAYS_SHORT[dObj.getDay()];
    const dayNum = String(dObj.getDate()).padStart(2, '0');
    const monthShort = dObj.toLocaleDateString('en-US', { month: 'short' });
    const dayAmt = (row.dayPoints * (state.pointRate || 41)).toFixed(2);
    const badgeTone = row.hasUsed ? 'billed' : 'upcoming';

    const statusBadge = row.hasUsed && row.hasUpcoming
      ? '<span class="day-status-chip used">Billed</span><span class="day-status-chip upcoming">Upcoming</span>'
      : row.hasUsed
        ? '<span class="day-status-chip used">Billed</span>'
        : '<span class="day-status-chip upcoming">Upcoming</span>';

    const mealChip = (mealObj, shortLabel, iconClass) => {
      if (!mealObj) {
        return `<span class="log-meal-chip"><i class="fa-solid ${iconClass}"></i> ${shortLabel}</span>`;
      }
      const cls = mealObj.used ? 'billed' : 'upcoming';
      return `<span class="log-meal-chip ${cls}"><i class="fa-solid ${iconClass}"></i> ${shortLabel}</span>`;
    };

    const div = document.createElement('div');
    div.className = 'log-card';
    div.innerHTML = `
      <div class="log-date-badge ${badgeTone}">
        <strong>${dayNum}</strong>
        <span>${monthShort}</span>
      </div>
      <div class="log-middle">
        <div class="log-title-line">
          <span>${DAYS_FULL[dObj.getDay()]}</span>
          ${row.maxGuests > 0 ? `<span style="color:var(--amber); font-size:0.72rem;">(+${row.maxGuests}G)</span>` : ''}
          ${statusBadge}
        </div>
        <div class="log-meals-chips">
          ${mealChip(row.breakfast, 'B', 'fa-mug-saucer')}
          ${mealChip(row.lunch, 'L', 'fa-utensils')}
          ${mealChip(row.dinner, 'D', 'fa-moon')}
        </div>
      </div>
      <div class="log-right">
        <div class="log-amount">₹${dayAmt}</div>
        <div class="log-pts">${row.dayPoints} ${row.dayPoints === 1 ? 'Pt' : 'Pts'}</div>
      </div>
    `;
    listEl.appendChild(div);
  });
}

// ---------------- Premium Calendar Picker ----------------

function getBookedDatesSet() {
  const bookedDates = new Set();
  Object.entries(state.serverBookings).forEach(([k, val]) => {
    if (val.action === 'book') {
      bookedDates.add(k.split('_')[0]);
    }
  });
  return bookedDates;
}

function openCalendarModal(focusWhich = 'start') {
  const { startDate, endDate } = state.reportFilter;
  const fallback = getBillingCycleRange(0);
  const start = startDate || fallback.start;
  const end = endDate || fallback.end;

  const focusDate = parseLocalDate(focusWhich === 'end' ? end : start);
  state.calendarState = {
    viewYear: focusDate.getFullYear(),
    viewMonth: focusDate.getMonth(),
    draftStart: start,
    draftEnd: end
  };

  renderCalendarGrid();
  document.getElementById('calendar-modal-backdrop').classList.add('active');
}

function closeCalendarModal() {
  document.getElementById('calendar-modal-backdrop').classList.remove('active');
}

function renderCalendarGrid() {
  const { viewYear, viewMonth, draftStart, draftEnd } = state.calendarState;
  const monthDate = new Date(viewYear, viewMonth, 1);
  document.getElementById('cal-month-label').textContent = monthDate.toLocaleDateString([], {
    month: 'long',
    year: 'numeric'
  });

  const previewEl = document.getElementById('cal-selection-preview');
  if (draftStart && draftEnd) {
    previewEl.textContent = `${formatDateReadable(draftStart)} – ${formatDateReadable(draftEnd)}`;
  } else if (draftStart) {
    previewEl.textContent = `${formatDateReadable(draftStart)} — tap end date`;
  } else {
    previewEl.textContent = 'Tap start and end date';
  }

  const gridEl = document.getElementById('cal-days-grid');
  gridEl.innerHTML = '';

  const firstWeekday = monthDate.getDay();
  const startGridDate = new Date(viewYear, viewMonth, 1 - firstWeekday);
  const todayStr = getLocalDateString();
  const bookedDates = getBookedDatesSet();

  for (let i = 0; i < 42; i++) {
    const cellDate = new Date(startGridDate);
    cellDate.setDate(startGridDate.getDate() + i);
    const cellStr = getLocalDateString(cellDate);
    const inCurrentMonth = cellDate.getMonth() === viewMonth;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cal-day';
    btn.textContent = String(cellDate.getDate());

    if (!inCurrentMonth) btn.classList.add('outside');
    if (cellStr === todayStr) btn.classList.add('is-today');
    if (bookedDates.has(cellStr)) btn.classList.add('has-booking');

    if (draftStart && draftEnd && cellStr > draftStart && cellStr < draftEnd) {
      btn.classList.add('in-range');
    }
    if (draftStart && cellStr === draftStart) btn.classList.add('range-start');
    if (draftEnd && cellStr === draftEnd) btn.classList.add('range-end');

    btn.addEventListener('click', () => handleCalendarDayClick(cellStr, cellDate));
    gridEl.appendChild(btn);
  }
}

function handleCalendarDayClick(dateStr, dateObj) {
  const { draftStart, draftEnd } = state.calendarState;
  if (!draftStart || (draftStart && draftEnd)) {
    state.calendarState.draftStart = dateStr;
    state.calendarState.draftEnd = '';
  } else if (dateStr < draftStart) {
    state.calendarState.draftEnd = draftStart;
    state.calendarState.draftStart = dateStr;
  } else {
    state.calendarState.draftEnd = dateStr;
  }
  state.calendarState.viewYear = dateObj.getFullYear();
  state.calendarState.viewMonth = dateObj.getMonth();
  renderCalendarGrid();
}

function applyCalendarSelection() {
  const { draftStart, draftEnd } = state.calendarState;
  if (!draftStart) {
    showToast('Select at least one date', 'error');
    return;
  }
  const finalEnd = draftEnd || draftStart;
  state.reportFilter = {
    ...state.reportFilter,
    mode: 'custom',
    cycleOffset: 0,
    startDate: draftStart,
    endDate: finalEnd
  };
  closeCalendarModal();
  renderReportView();
}

// ---------------- Account / Login & Logout Details View ----------------

function buildFullExpenditureData() {
  const rate = state.pointRate || 41;
  const allSummary = computeReportSummary('', '');
  // rows are sorted newest -> oldest; reverse for chronological report sections
  const chronoRows = [...allSummary.rows].reverse();

  // Group by Week (Sun - Sat)
  const weeklyMap = {};
  // Group by Billing Cycle (26 - 25)
  const monthlyMap = {};
  // Group by Year
  const annualMap = {};

  chronoRows.forEach(row => {
    const dObj = parseLocalDate(row.date);
    const yearKey = String(dObj.getFullYear());

    // Week key: Sunday date string
    const sunObj = new Date(dObj.getFullYear(), dObj.getMonth(), dObj.getDate() - dObj.getDay());
    const satObj = new Date(sunObj.getFullYear(), sunObj.getMonth(), sunObj.getDate() + 6);
    const weekStart = getLocalDateString(sunObj);
    const weekEnd = getLocalDateString(satObj);

    if (!weeklyMap[weekStart]) {
      weeklyMap[weekStart] = {
        weekStart,
        weekEnd,
        label: `${formatDateReadable(weekStart)} – ${formatDateReadable(weekEnd)}`,
        bCount: 0,
        lCount: 0,
        dCount: 0,
        meals: 0,
        usedPts: 0,
        upcomingPts: 0,
        totalPts: 0,
        dayDetails: []
      };
    }

    // Cycle key: cycle end month (26th prev -> 25th end)
    const dayNum = dObj.getDate();
    const cycleStartMonth = dayNum < 26 ? dObj.getMonth() - 1 : dObj.getMonth();
    const cStartObj = new Date(dObj.getFullYear(), cycleStartMonth, 26);
    const cEndObj = new Date(dObj.getFullYear(), cycleStartMonth + 1, 25);
    const cycleKey = getLocalDateString(cStartObj);
    const cycleLabel = `${cEndObj.toLocaleDateString([], { month: 'short' })} ${cEndObj.getFullYear()} Cycle`;

    if (!monthlyMap[cycleKey]) {
      monthlyMap[cycleKey] = {
        cycleKey,
        label: cycleLabel,
        range: `${formatDateReadable(getLocalDateString(cStartObj))} – ${formatDateReadable(getLocalDateString(cEndObj))}`,
        meals: 0,
        usedPts: 0,
        upcomingPts: 0,
        totalPts: 0
      };
    }

    if (!annualMap[yearKey]) {
      annualMap[yearKey] = {
        year: yearKey,
        meals: 0,
        usedPts: 0,
        upcomingPts: 0,
        totalPts: 0
      };
    }

    const dayMealTags = [];
    let dayMealsCount = 0;
    if (row.breakfast) {
      weeklyMap[weekStart].bCount += 1;
      dayMealsCount += 1;
      dayMealTags.push(`B(${row.breakfast.used ? 'Billed' : 'Upcoming'})`);
    }
    if (row.lunch) {
      weeklyMap[weekStart].lCount += 1;
      dayMealsCount += 1;
      dayMealTags.push(`L(${row.lunch.used ? 'Billed' : 'Upcoming'})`);
    }
    if (row.dinner) {
      weeklyMap[weekStart].dCount += 1;
      dayMealsCount += 1;
      dayMealTags.push(`D(${row.dinner.used ? 'Billed' : 'Upcoming'})`);
    }

    const w = weeklyMap[weekStart];
    w.meals += dayMealsCount;
    w.usedPts += row.dayUsedPoints;
    w.upcomingPts += row.dayUpcomingPoints;
    w.totalPts += row.dayPoints;
    w.dayDetails.push(`${DAYS_SHORT[dObj.getDay()]} ${formatDateDMY(row.date).slice(0, 5)}: ${dayMealTags.join(' ')}`);

    const m = monthlyMap[cycleKey];
    m.meals += dayMealsCount;
    m.usedPts += row.dayUsedPoints;
    m.upcomingPts += row.dayUpcomingPoints;
    m.totalPts += row.dayPoints;

    const a = annualMap[yearKey];
    a.meals += dayMealsCount;
    a.usedPts += row.dayUsedPoints;
    a.upcomingPts += row.dayUpcomingPoints;
    a.totalPts += row.dayPoints;
  });

  return {
    rate,
    allSummary,
    chronoRows,
    weekly: Object.values(weeklyMap).sort((a, b) => b.weekStart.localeCompare(a.weekStart)),
    monthly: Object.values(monthlyMap).sort((a, b) => b.cycleKey.localeCompare(a.cycleKey)),
    annual: Object.values(annualMap).sort((a, b) => b.year.localeCompare(a.year))
  };
}

function csvCell(val) {
  const s = String(val ?? '');
  return `"${s.replace(/"/g, '""')}"`;
}

function downloadExpenditureCSV() {
  if (!state.currentUser) return;
  const data = buildFullExpenditureData();
  if (!data.chronoRows.length) {
    showToast('No booking records found to download', 'info');
    return;
  }

  const r = data.rate;
  const s = data.allSummary;
  const lines = [];

  lines.push(['Suprabhatham Mess - Financial Expenditure Report'].map(csvCell).join(','));
  lines.push(['Member Name', state.currentUser.name || '', 'Token', `#${state.currentUser.token || ''}`].map(csvCell).join(','));
  lines.push(['Department', state.currentUser.category || '', 'Point Rate (INR)', r.toFixed(2)].map(csvCell).join(','));
  lines.push(['Generated On', new Date().toLocaleString()].map(csvCell).join(','));
  lines.push('');

  lines.push(['1. TOTAL EXPENDITURE TILL DATE'].map(csvCell).join(','));
  lines.push(['Category', 'Meals', 'Points', 'Amount (INR)'].map(csvCell).join(','));
  lines.push(['Billed (Confirmed)', s.usedMeals, s.usedPoints, s.usedAmount.toFixed(2)].map(csvCell).join(','));
  lines.push(['Upcoming (Booked)', s.upcomingMeals, s.upcomingPoints, s.upcomingAmount.toFixed(2)].map(csvCell).join(','));
  lines.push(['Grand Total Till Date', s.totalMeals, s.totalPoints, s.totalAmount.toFixed(2)].map(csvCell).join(','));
  lines.push('');

  lines.push(['2. ANNUAL SUMMARY'].map(csvCell).join(','));
  lines.push(['Year', 'Meals', 'Billed Pts', 'Billed Amount (INR)', 'Upcoming Pts', 'Upcoming Amount (INR)', 'Total Pts', 'Total Amount (INR)'].map(csvCell).join(','));
  data.annual.forEach(a => {
    lines.push([
      a.year, a.meals, a.usedPts, (a.usedPts * r).toFixed(2),
      a.upcomingPts, (a.upcomingPts * r).toFixed(2),
      a.totalPts, (a.totalPts * r).toFixed(2)
    ].map(csvCell).join(','));
  });
  lines.push('');

  lines.push(['3. MONTHLY BILLING CYCLES (26th - 25th)'].map(csvCell).join(','));
  lines.push(['Cycle', 'Period', 'Meals', 'Billed Pts', 'Billed Amount (INR)', 'Upcoming Pts', 'Upcoming Amount (INR)', 'Total Pts', 'Total Amount (INR)'].map(csvCell).join(','));
  data.monthly.forEach(m => {
    lines.push([
      m.label, m.range, m.meals, m.usedPts, (m.usedPts * r).toFixed(2),
      m.upcomingPts, (m.upcomingPts * r).toFixed(2),
      m.totalPts, (m.totalPts * r).toFixed(2)
    ].map(csvCell).join(','));
  });
  lines.push('');

  lines.push(['4. WEEKLY BREAKDOWN (WHAT BOOKED & COST EACH WEEK)'].map(csvCell).join(','));
  lines.push(['Week Range', 'Breakfasts', 'Lunches', 'Dinners', 'Total Meals', 'Billed Pts', 'Billed Cost (INR)', 'Upcoming Pts', 'Upcoming Cost (INR)', 'Total Pts', 'Total Cost (INR)', 'Day-by-Day Bookings'].map(csvCell).join(','));
  data.weekly.forEach(w => {
    lines.push([
      w.label, w.bCount, w.lCount, w.dCount, w.meals,
      w.usedPts, (w.usedPts * r).toFixed(2),
      w.upcomingPts, (w.upcomingPts * r).toFixed(2),
      w.totalPts, (w.totalPts * r).toFixed(2),
      w.dayDetails.join(' | ')
    ].map(csvCell).join(','));
  });
  lines.push('');

  lines.push(['5. COMPLETE DAILY LOG'].map(csvCell).join(','));
  lines.push(['Date', 'Day', 'Breakfast', 'Lunch', 'Dinner', 'Billed Pts', 'Upcoming Pts', 'Total Pts', 'Day Cost (INR)'].map(csvCell).join(','));
  [...data.chronoRows].reverse().forEach(row => {
    const dObj = parseLocalDate(row.date);
    const fmtMeal = m => (!m ? '-' : m.used ? 'Billed' : 'Upcoming');
    lines.push([
      formatDateDMY(row.date),
      DAYS_SHORT[dObj.getDay()],
      fmtMeal(row.breakfast),
      fmtMeal(row.lunch),
      fmtMeal(row.dinner),
      row.dayUsedPoints,
      row.dayUpcomingPoints,
      row.dayPoints,
      (row.dayPoints * r).toFixed(2)
    ].map(csvCell).join(','));
  });

  const csvContent = '\uFEFF' + lines.join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `Suprabhatham_Mess_Report_Token_${state.currentUser.token}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('Financial CSV downloaded', 'success');
}

function openPrintableExpenditureReport() {
  if (!state.currentUser) return;
  const data = buildFullExpenditureData();
  if (!data.chronoRows.length) {
    showToast('No booking records found', 'info');
    return;
  }

  const r = data.rate;
  const s = data.allSummary;

  const annualCardsHtml = data.annual.map(a => `
    <div class="stmt-period-card">
      <div class="stmt-period-head">
        <strong>Year ${escapeHtml(a.year)}</strong>
        <span>${a.meals} meals</span>
      </div>
      <div class="stmt-period-used">₹${(a.usedPts * r).toFixed(2)}</div>
      <div class="stmt-period-meta">
        Billed: ${a.usedPts} Pts • Upcoming: ₹${(a.upcomingPts * r).toFixed(2)} (${a.upcomingPts} Pts) • Total: ₹${(a.totalPts * r).toFixed(2)}
      </div>
    </div>
  `).join('');

  const monthlyCardsHtml = data.monthly.map(m => `
    <div class="stmt-period-card">
      <div class="stmt-period-head">
        <strong>${escapeHtml(m.label)}</strong>
        <span>${m.meals} meals</span>
      </div>
      <div class="stmt-period-used">₹${(m.usedPts * r).toFixed(2)}</div>
      <div class="stmt-period-meta">${escapeHtml(m.range)}</div>
      <div class="stmt-period-meta">
        Billed: ${m.usedPts} Pts • Upcoming: ₹${(m.upcomingPts * r).toFixed(2)} • Total: ₹${(m.totalPts * r).toFixed(2)}
      </div>
    </div>
  `).join('');

  const weeklyCardsHtml = data.weekly.map(w => `
    <div class="stmt-week-card">
      <div class="stmt-week-top">
        <div>
          <div class="stmt-week-title">${escapeHtml(w.label)}</div>
          <div class="stmt-week-counts">B: ${w.bCount} • L: ${w.lCount} • D: ${w.dCount} (${w.meals} meals)</div>
        </div>
        <div class="stmt-week-cost">
          <strong>₹${(w.usedPts * r).toFixed(2)} billed</strong>
          <small>${w.upcomingPts > 0 ? `Total: ₹${(w.totalPts * r).toFixed(2)} (${w.totalPts} Pts)` : `${w.usedPts} Pts`}</small>
        </div>
      </div>
      <div class="stmt-week-days">${escapeHtml(w.dayDetails.join('  •  '))}</div>
    </div>
  `).join('');

  document.getElementById('statement-content').innerHTML = `
    <div class="stmt-brand-header">
      <div class="stmt-brand-left">
        <img src="logo.svg" alt="Logo" />
        <div>
          <h4>Suprabhatham Mess</h4>
          <span>Financial Expenditure Statement</span>
        </div>
      </div>
      <div class="stmt-member-meta">
        <div><strong>${escapeHtml(state.currentUser.name || '')}</strong> (#${escapeHtml(state.currentUser.token || '')})</div>
        <div>${escapeHtml(state.currentUser.category || '')} • ₹${r.toFixed(2)} / pt • ${escapeHtml(new Date().toLocaleDateString())}</div>
      </div>
    </div>

    <div class="stmt-hero">
      <div class="stmt-hero-top">
        <span class="lime-pill">TOTAL BILLED</span>
        <span class="dark-hero-user">${s.usedMeals} meals</span>
      </div>
      <div class="stmt-hero-main">
        <div>
          <div class="stmt-hero-amount">₹${s.usedAmount.toFixed(2)}</div>
          <div class="stmt-hero-sub">Confirmed spend till date (${s.usedPoints} Billed Pts)</div>
        </div>
        <div class="ring-badge">
          <span>${s.usedPoints}</span>
          <small>Billed Pts</small>
        </div>
      </div>
      <div class="stmt-hero-secondary">
        <div class="stmt-hero-sec-item">
          <small>Upcoming Booked</small>
          <span>₹${s.upcomingAmount.toFixed(2)} (${s.upcomingPoints} Pts • ${s.upcomingMeals} meals)</span>
        </div>
        <div class="stmt-hero-sec-item">
          <small>Total Booked Till Date</small>
          <span>₹${s.totalAmount.toFixed(2)} (${s.totalPoints} Pts • ${s.totalMeals} meals)</span>
        </div>
      </div>
    </div>

    <h4 class="stmt-section-title">Annual Summary</h4>
    <div class="stmt-cards-grid ${data.annual.length === 1 ? 'single' : ''}">${annualCardsHtml}</div>

    <h4 class="stmt-section-title">Monthly Cycles (26th – 25th)</h4>
    <div class="stmt-cards-grid ${data.monthly.length === 1 ? 'single' : ''}">${monthlyCardsHtml}</div>

    <h4 class="stmt-section-title">Weekly Details (Booked &amp; Cost Each Week)</h4>
    <div class="stmt-week-list">${weeklyCardsHtml}</div>
  `;

  document.getElementById('statement-modal-backdrop').classList.add('active');
}

function closePrintableStatement() {
  document.getElementById('statement-modal-backdrop').classList.remove('active');
}

function renderAccountView() {
  const user = state.currentUser;
  if (!user) return;

  const initials = (user.name || 'U')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(w => w[0])
    .join('')
    .toUpperCase();

  document.getElementById('acc-avatar').textContent = initials || 'U';
  document.getElementById('acc-name').innerHTML = renderStyledText(user.name || 'Member');
  document.getElementById('acc-sub').textContent = `${user.category || 'MEMBER'} • ${(user.role || 'user').toUpperCase()}`;

  const statusVal = (user.status || 'active').toUpperCase();
  const badge = document.getElementById('acc-status-badge');
  badge.textContent = statusVal;

  document.getElementById('det-token').textContent = `#${user.token || '--'}`;
  document.getElementById('det-category').textContent = user.category || '--';
  document.getElementById('det-phone').textContent = user.phone || '--';
  document.getElementById('det-email').textContent = user.email || '--';
  document.getElementById('det-login-time').textContent = formatTimeShort(user.loggedInAt);
  document.getElementById('det-last-sync').textContent = formatTimeShort(state.lastSyncedAt);

  const allSummary = computeReportSummary('', '');
  document.getElementById('acc-total-spent-pill').textContent = `₹${allSummary.totalAmount.toFixed(2)}`;
  document.getElementById('acc-report-sub').textContent =
    `Billed: ₹${allSummary.usedAmount.toFixed(2)} (${allSummary.usedPoints} Pts) • Total Till Date: ${allSummary.totalPoints} Pts (${allSummary.totalMeals} meals)`;
}

// ---------------- Cut-off Reminder Loop ----------------

function checkCutoffReminders() {
  if (!state.currentUser) return;
  const now = new Date();
  const h = now.getHours();
  const m = now.getMinutes();

  let info = null;
  if (h === 5 && m === 30) info = { key: 'B', label: 'Breakfast', cutoff: '6:00 AM' };
  else if (h === 9 && m === 30) info = { key: 'L', label: 'Lunch', cutoff: '10:00 AM' };
  else if (h === 15 && m === 30) info = { key: 'D', label: 'Dinner', cutoff: '4:00 PM' };

  if (info && state.lastAlertKey !== `${getLocalDateString()}_${info.key}`) {
    state.lastAlertKey = `${getLocalDateString()}_${info.key}`;
    playBeepSound();
    showModal({
      title: 'Cut-off Reminder',
      html: `<strong>${info.label}</strong> closes in 30 mins (<strong>${info.cutoff}</strong>).`,
      tone: 'warning',
      icon: 'fa-bell',
      autoCloseMs: 6000,
      actions: [{ label: 'OK' }]
    });
  }
}

// ---------------- Event Wiring & Init ----------------

function shiftSelectedDay(deltaDays) {
  if (state.activeNav === 'booking') {
    state.weekBaseDate.setDate(state.weekBaseDate.getDate() + deltaDays * 7);
    renderBookingView();
    return;
  }
  const base = parseLocalDate(state.selectedDayStr || getLocalDateString());
  base.setDate(base.getDate() + deltaDays);
  state.selectedDayStr = getLocalDateString(base);
  if (state.activeNav !== 'home') {
    switchNav('home');
  } else {
    updateTopPillLabel();
    renderHomeView();
  }
}

function wireEvents() {
  document.getElementById('auth-tab-login').addEventListener('click', () => switchAuthTab('login'));
  document.getElementById('auth-tab-register').addEventListener('click', () => switchAuthTab('register'));
  document.getElementById('login-form').addEventListener('submit', handleLogin);
  document.getElementById('register-form').addEventListener('submit', handleRegister);
  document.getElementById('btn-forgot-password').addEventListener('click', handleForgotPassword);
  document.getElementById('btn-clear-saved-tokens').addEventListener('click', () => {
    localStorage.removeItem(STORAGE_KEYS.savedTokens);
    renderSavedTokenChips();
  });

  document.querySelectorAll('[data-toggle-pass]').forEach(btn => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.togglePass);
      const icon = btn.querySelector('i');
      if (input.type === 'password') {
        input.type = 'text';
        icon.className = 'fa-solid fa-eye-slash';
      } else {
        input.type = 'password';
        icon.className = 'fa-solid fa-eye';
      }
    });
  });

  document.querySelectorAll('[data-nav]').forEach(btn => {
    btn.addEventListener('click', () => switchNav(btn.dataset.nav));
  });
  document.querySelectorAll('[data-jump-nav]').forEach(btn => {
    btn.addEventListener('click', () => switchNav(btn.dataset.jumpNav));
  });

  document.getElementById('btn-top-prev-day').addEventListener('click', () => shiftSelectedDay(-1));
  document.getElementById('btn-top-next-day').addEventListener('click', () => shiftSelectedDay(1));

  document.getElementById('btn-account-refresh').addEventListener('click', () => refreshAllServerData(true));
  document.getElementById('btn-download-csv').addEventListener('click', downloadExpenditureCSV);
  document.getElementById('btn-download-pdf').addEventListener('click', openPrintableExpenditureReport);
  document.getElementById('btn-statement-close').addEventListener('click', closePrintableStatement);
  document.getElementById('btn-statement-print').addEventListener('click', () => window.print());
  document.getElementById('btn-sidebar-logout').addEventListener('click', confirmLogout);
  document.getElementById('btn-account-logout').addEventListener('click', confirmLogout);

  document.getElementById('toggle-sound-alerts').addEventListener('click', () => {
    state.prefs.soundAlerts = !state.prefs.soundAlerts;
    savePrefs();
  });

  document.getElementById('btn-reset-this-week').addEventListener('click', () => {
    state.weekBaseDate = new Date();
    renderBookingView();
  });

  document.getElementById('btn-select-all-open').addEventListener('click', () => bulkToggleOpenWeek(true));
  document.getElementById('btn-clear-all-open').addEventListener('click', () => bulkToggleOpenWeek(false));
  document.getElementById('btn-discard-bookings').addEventListener('click', discardWeeklyChanges);
  document.getElementById('btn-save-bookings').addEventListener('click', saveWeeklyChanges);

  document.getElementById('btn-guest-cancel').addEventListener('click', closeGuestModal);
  document.getElementById('btn-guest-apply').addEventListener('click', applyGuestModal);

  document.getElementById('btn-rep-cycle-prev').addEventListener('click', () => {
    const nextOffset = state.reportFilter.mode === 'cycle' ? state.reportFilter.cycleOffset - 1 : -1;
    setReportCycle(nextOffset);
  });
  document.getElementById('btn-rep-cycle-next').addEventListener('click', () => {
    const nextOffset = state.reportFilter.mode === 'cycle' ? Math.min(0, state.reportFilter.cycleOffset + 1) : 0;
    setReportCycle(nextOffset);
  });

  document.getElementById('btn-open-calendar').addEventListener('click', () => openCalendarModal('start'));
  document.getElementById('btn-report-sort').addEventListener('click', () => {
    document.getElementById('rep-sort-bar').classList.toggle('hidden');
  });
  document.querySelectorAll('[data-sort]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.reportFilter.sortBy = btn.dataset.sort;
      document.getElementById('rep-sort-bar').classList.add('hidden');
      renderReportView();
    });
  });
  document.getElementById('btn-pick-start').addEventListener('click', () => openCalendarModal('start'));
  document.getElementById('btn-pick-end').addEventListener('click', () => openCalendarModal('end'));
  document.getElementById('btn-cal-close').addEventListener('click', closeCalendarModal);
  document.getElementById('btn-cal-prev-month').addEventListener('click', () => {
    const d = new Date(state.calendarState.viewYear, state.calendarState.viewMonth - 1, 1);
    state.calendarState.viewYear = d.getFullYear();
    state.calendarState.viewMonth = d.getMonth();
    renderCalendarGrid();
  });
  document.getElementById('btn-cal-next-month').addEventListener('click', () => {
    const d = new Date(state.calendarState.viewYear, state.calendarState.viewMonth + 1, 1);
    state.calendarState.viewYear = d.getFullYear();
    state.calendarState.viewMonth = d.getMonth();
    renderCalendarGrid();
  });
  document.getElementById('btn-cal-reset').addEventListener('click', () => {
    const { start, end } = getBillingCycleRange(0);
    state.calendarState.draftStart = start;
    state.calendarState.draftEnd = end;
    renderCalendarGrid();
  });
  document.getElementById('btn-cal-apply').addEventListener('click', applyCalendarSelection);

  document.getElementById('modal-backdrop').addEventListener('click', e => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });
  document.getElementById('guest-modal-backdrop').addEventListener('click', e => {
    if (e.target.id === 'guest-modal-backdrop') closeGuestModal();
  });
  document.getElementById('calendar-modal-backdrop').addEventListener('click', e => {
    if (e.target.id === 'calendar-modal-backdrop') closeCalendarModal();
  });
  document.getElementById('statement-modal-backdrop').addEventListener('click', e => {
    if (e.target.id === 'statement-modal-backdrop') closePrintableStatement();
  });
}

function initElasticPullToRefresh() {
  const indicator = document.getElementById('ptr-indicator');
  const spinnerSvg = document.getElementById('ptr-spinner-svg');
  const mainArea = document.getElementById('main-scroll-area');
  if (!indicator || !spinnerSvg || !mainArea) return;

  const DEAD_ZONE = 16;
  const TRIGGER_DIST = 78;
  const MAX_DIST = 116;

  let tracking = false;
  let pulling = false;
  let isRefreshing = false;
  let startX = 0;
  let startY = 0;
  let currentPull = 0;

  function setPullVisuals(pullDist, animated = false) {
    mainArea.classList.toggle('ptr-animating', animated);
    indicator.classList.toggle('is-dragging', !animated && pullDist > 0);

    if (pullDist <= 0) {
      mainArea.style.transform = '';
      indicator.style.transform = '';
      indicator.style.opacity = '';
      indicator.classList.remove('is-ready');
      spinnerSvg.style.transform = '';
      return;
    }

    const progress = Math.min(1, pullDist / TRIGGER_DIST);
    const scale = 0.72 + progress * 0.28;
    const indicatorY = -44 + pullDist * 0.76;

    mainArea.style.transform = `translate3d(0, ${pullDist * 0.42}px, 0)`;
    indicator.style.transform = `translate(-50%, ${indicatorY}px) scale(${scale})`;
    indicator.style.opacity = String(Math.min(1, progress * 1.15));
    indicator.classList.toggle('is-ready', pullDist >= TRIGGER_DIST);
    spinnerSvg.style.transform = `rotate(${Math.round(progress * 280)}deg)`;
  }

  function beginPull(x, y, target) {
    if (isRefreshing || !state.currentUser) return;
    if (document.querySelector('.modal-backdrop.active')) return;
    if ((window.scrollY || document.documentElement.scrollTop || 0) > 1) return;
    if (target && target.closest && target.closest('button, a, input, select, textarea, .rep-cycles-scroll')) return;
    tracking = true;
    pulling = false;
    startX = x;
    startY = y;
    currentPull = 0;
  }

  function movePull(x, y, cancelableEvent) {
    if (!tracking || isRefreshing) return;
    const dx = x - startX;
    const dy = y - startY;

    if (!pulling) {
      if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 10) {
        tracking = false;
        return;
      }
      if (dy < DEAD_ZONE || (window.scrollY || document.documentElement.scrollTop || 0) > 1) {
        if (dy < -6) tracking = false;
        return;
      }
      pulling = true;
    }

    if (dy <= DEAD_ZONE) {
      currentPull = 0;
      setPullVisuals(0, false);
      return;
    }

    if (cancelableEvent && cancelableEvent.cancelable) cancelableEvent.preventDefault();
    // Heavy elastic damping so accidental light swipes never trigger refresh
    const damped = Math.min(MAX_DIST, Math.pow(dy - DEAD_ZONE, 0.72) * 1.45);
    currentPull = damped;
    setPullVisuals(damped, false);
  }

  window.addEventListener(
    'touchstart',
    e => {
      if (e.touches.length !== 1) return;
      beginPull(e.touches[0].clientX, e.touches[0].clientY, null);
    },
    { passive: true }
  );

  window.addEventListener(
    'touchmove',
    e => {
      if (e.touches.length !== 1) return;
      movePull(e.touches[0].clientX, e.touches[0].clientY, e);
    },
    { passive: false }
  );

  window.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    beginPull(e.clientX, e.clientY, e.target);
  });

  window.addEventListener('mousemove', e => {
    if (!tracking) return;
    movePull(e.clientX, e.clientY, null);
  });

  async function finishPull() {
    if (!tracking) return;
    tracking = false;
    if (!pulling) return;
    pulling = false;

    if (currentPull >= TRIGGER_DIST && !isRefreshing) {
      isRefreshing = true;
      currentPull = 0;
      mainArea.classList.add('ptr-animating');
      mainArea.style.transform = 'translate3d(0, 44px, 0)';
      indicator.classList.remove('is-dragging', 'is-ready');
      indicator.classList.add('is-refreshing');
      spinnerSvg.style.transform = '';
      if (navigator.vibrate) {
        try {
          navigator.vibrate(12);
        } catch {}
      }
      const started = Date.now();
      try {
        await refreshAllServerData(true);
      } finally {
        const elapsed = Date.now() - started;
        if (elapsed < 480) {
          await new Promise(resolve => setTimeout(resolve, 480 - elapsed));
        }
        indicator.classList.remove('is-refreshing');
        setPullVisuals(0, true);
        isRefreshing = false;
      }
    } else {
      currentPull = 0;
      setPullVisuals(0, true);
    }
  }

  window.addEventListener('touchend', finishPull, { passive: true });
  window.addEventListener('touchcancel', finishPull, { passive: true });
  window.addEventListener('mouseup', finishPull);
}

function initApp() {
  loadPrefs();
  wireEvents();
  initElasticPullToRefresh();
  renderSavedTokenChips();

  // Prevent Safari double-tap/gesture zoom without blocking vertical scrolling
  document.addEventListener('gesturestart', e => e.preventDefault(), { passive: false });
  setInterval(() => {
    checkCutoffReminders();
    if (state.currentUser) {
      if (state.activeNav === 'home') renderHomeView();
      if (state.activeNav === 'booking') renderBookingView();
    }
  }, 30000);

  try {
    const saved = localStorage.getItem(STORAGE_KEYS.session);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed && parsed.token) {
        state.currentUser = parsed;
        enterApp();
        return;
      }
    }
  } catch (e) {
    console.warn(e);
  }
}

document.addEventListener('DOMContentLoaded', initApp);
