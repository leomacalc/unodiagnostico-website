#!/usr/bin/env node
// Diz se hoje (horário de Brasília) é o primeiro dia útil do mês: segunda a sexta, sem feriado
// nacional, Carnaval nem Sexta-feira Santa. Imprime "sim" ou "nao". Uso: node scripts/primeiro-dia-util.js [AAAA-MM-DD]
function pascoa(a) { // algoritmo de Meeus
  var b = a % 19, c = Math.floor(a / 100), d = a % 100, e = Math.floor(c / 4), f = c % 4, g = Math.floor((c + 8) / 25),
    h = Math.floor((c - g + 1) / 3), i = (19 * b + c - e - h + 15) % 30, k = Math.floor(d / 4), l = d % 4,
    m = (32 + 2 * f + 2 * k - i - l) % 7, n = Math.floor((b + 11 * i + 22 * m) / 451), mes = Math.floor((i + m - 7 * n + 114) / 31);
  return new Date(Date.UTC(a, mes - 1, ((i + m - 7 * n + 114) % 31) + 1));
}
function iso(d) { return d.toISOString().slice(0, 10); }
function mais(d, n) { var x = new Date(d); x.setUTCDate(x.getUTCDate() + n); return x; }
function util(d) {
  var w = d.getUTCDay(), a = d.getUTCFullYear(), md = iso(d).slice(5);
  if (w === 0 || w === 6) return false;
  if (['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25'].indexOf(md) >= 0) return false;
  var p = pascoa(a);
  return [mais(p, -48), mais(p, -47), mais(p, -2)].map(iso).indexOf(iso(d)) < 0;
}
var hoje = process.argv[2] || new Date(Date.now() - 3 * 36e5).toISOString().slice(0, 10);
var d = new Date(hoje + 'T00:00:00Z'), primeiro = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
while (!util(primeiro)) primeiro = mais(primeiro, 1);
console.log(iso(primeiro) === hoje ? 'sim' : 'nao');
