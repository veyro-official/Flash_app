/* =========================================================
   telegram.js — валидация Telegram-username профиля
   Видеозвонки выполняются встроенным WebRTC-модулем
   и НЕ перенаправляют игроков в Telegram.
   ========================================================= */

function validateAndNormalizeUsername(raw) {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    return { valid: false, normalized: '', error: 'Пустой username' };
  }
  const withAt = trimmed.startsWith('@') ? trimmed : `@${trimmed}`;
  // Telegram username: 5–32 символа [a-zA-Z0-9_]
  if (!/^@[a-zA-Z][a-zA-Z0-9_]{3,30}[a-zA-Z0-9]$/.test(withAt)) {
    return {
      valid: false,
      normalized: '',
      error: 'Укажите корректный Telegram-username (например: @kolya_flash, от 5 символов латиницы/цифр/_).'
    };
  }
  return { valid: true, normalized: withAt, error: null };
}

window.TelegramModule = {
  validateAndNormalizeUsername
};
