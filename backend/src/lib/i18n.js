'use strict';

// Minimal server-side strings for notifications (en/hi). Unknown lang/type falls back to English.
const LANGS = ['en', 'hi'];
const dict = {
  en: {
    RIDE_ACCEPTED: ['Captain on the way', '{captain} accepted your ride.'],
    CAPTAIN_ARRIVED: ['Captain has arrived', 'Your captain is waiting at the pickup point.'],
    RIDE_STARTED: ['Ride started', 'Have a safe trip!'],
    RIDE_COMPLETED: ['Ride completed', 'Your ride has ended. Fare: ₹{fare}.'],
    RIDE_CANCELLED: ['Ride cancelled', 'Your ride was cancelled.'],
    CHAT_MESSAGE: ['New message', '{body}'],
    PAYMENT_REQUIRED: ['Payment pending', 'Please pay ₹{amount} for your ride.'],
    SCHEDULED_DISPATCHED: ['Scheduled ride booked', 'We are finding a captain for your scheduled ride.'],
    SCHEDULED_FAILED: ['Scheduled ride failed', 'We could not book your scheduled ride.'],
    TIP_RECEIVED: ['You received a tip', 'A passenger tipped you ₹{amount}.'],
    REFERRAL_REWARD: ['Referral reward', '₹{amount} was added to your wallet.'],
  },
  hi: {
    RIDE_ACCEPTED: ['कैप्टन आ रहे हैं', '{captain} ने आपकी राइड स्वीकार की।'],
    CAPTAIN_ARRIVED: ['कैप्टन पहुँच गए हैं', 'आपके कैप्टन पिकअप पॉइंट पर इंतज़ार कर रहे हैं।'],
    RIDE_STARTED: ['राइड शुरू हुई', 'आपकी यात्रा सुरक्षित हो!'],
    RIDE_COMPLETED: ['राइड पूरी हुई', 'आपकी राइड समाप्त हुई। किराया: ₹{fare}।'],
    RIDE_CANCELLED: ['राइड रद्द', 'आपकी राइड रद्द कर दी गई।'],
    CHAT_MESSAGE: ['नया संदेश', '{body}'],
    PAYMENT_REQUIRED: ['भुगतान बाकी', 'कृपया अपनी राइड के लिए ₹{amount} का भुगतान करें।'],
    SCHEDULED_DISPATCHED: ['शेड्यूल राइड बुक हुई', 'हम आपकी शेड्यूल राइड के लिए कैप्टन ढूँढ रहे हैं।'],
    SCHEDULED_FAILED: ['शेड्यूल राइड विफल', 'हम आपकी शेड्यूल राइड बुक नहीं कर सके।'],
    TIP_RECEIVED: ['आपको टिप मिली', 'एक यात्री ने आपको ₹{amount} की टिप दी।'],
    REFERRAL_REWARD: ['रेफ़रल इनाम', '₹{amount} आपके वॉलेट में जोड़े गए।'],
  },
};

const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined || vars[k] === null ? '' : String(vars[k])));
const rupees = (paise) => { const p = Number(paise || 0); return (p / 100).toFixed(p % 100 ? 2 : 0); };

function t(lang, type, vars = {}) {
  const entry = (dict[LANGS.includes(lang) ? lang : 'en'] || dict.en)[type] || dict.en[type];
  if (!entry) return { title: String(type).slice(0, 120), body: '' };
  return { title: fill(entry[0], vars).slice(0, 120), body: fill(entry[1], vars).slice(0, 300) };
}

module.exports = { t, LANGS, rupees };
