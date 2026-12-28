// Accepts 05XXXXXXXX, 5XXXXXXXX, 9665XXXXXXXX, +9665XXXXXXXX and returns 05XXXXXXXX
function normalizeSaudiPhone(input) {
  if (input === undefined || input === null) return null;
  let s = String(input).replace(/[\s\-()\.]/g, '');
  if (s.startsWith('+966')) s = s.slice(4);
  else if (s.startsWith('00966')) s = s.slice(5);
  else if (s.startsWith('966') && s.length > 9) s = s.slice(3);
  if (/^5\d{8}$/.test(s)) return '0' + s;
  if (/^05\d{8}$/.test(s)) return s;
  return null;
}

module.exports = { normalizeSaudiPhone };
