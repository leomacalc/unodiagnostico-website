    // --- WhatsApp de quem veio de anúncio do Google ---------------------------------------------
    // Fonte única: src/js/ads-whatsapp.js. O build injeta este trecho no <head> de todas as páginas.
    // Visita com gclid, gbraid ou wbraid no endereço (marca automática do Google Ads): a mensagem pronta
    // dos botões de WhatsApp passa de "Vim pelo site..." para "Vi seu anúncio no Google e vim pelo site...".
    // É por essa frase que a Luna põe a etiqueta de origem no Chatwoot: não mudar sem mudar lá também.
    // Se data/site.json tiver "whatsapp_ads", esses botões também abrem o número dos anúncios.
    // Nada é gravado no navegador: a marca "origem=anuncio" segue nos links entre páginas do site.
    (function () {
      var MAIN = '{{WHATSAPP_MAIN}}';
      var ADS = '{{WHATSAPP_ADS}}';
      var MAIN_LABEL = '{{PHONE_LABEL}}';
      var ADS_LABEL = '{{WHATSAPP_ADS_LABEL}}';
      if (!/[?&](gclid|gbraid|wbraid)=[^&]|[?&]origem=anuncio(&|$)/.test(location.search)) return;

      function fix(a) {
        var href = a.getAttribute('href') || '';
        if (href.indexOf('phone=' + MAIN) >= 0) {
          a.setAttribute('href', href.replace('phone=' + MAIN, 'phone=' + ADS)
            .replace(/Vim%20pelo%20(site|blog)/, 'Vi%20seu%20an%C3%BAncio%20no%20Google%20e%20vim%20pelo%20$1'));
        } else if (a.host === location.host && /^https?:$/.test(a.protocol) && a.pathname !== location.pathname && !/[?&]origem=/.test(a.search)) {
          a.search += (a.search ? '&' : '?') + 'origem=anuncio';
        }
      }
      // No clique, e não só ao abrir a página: o botão da janela de exames monta o link na hora.
      ['pointerdown', 'click'].forEach(function (type) {
        document.addEventListener(type, function (e) {
          var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
          if (a) fix(a);
        }, true);
      });
      // Botões que mostram o número (topo das landings, FAQ) passam a mostrar o dos anúncios.
      document.addEventListener('DOMContentLoaded', function () {
        document.querySelectorAll('a[href*="phone=' + MAIN + '"]').forEach(function (a) {
          fix(a);
          Array.prototype.forEach.call(a.childNodes, function (n) {
            if (n.nodeType === 3 && n.nodeValue.indexOf(MAIN_LABEL) >= 0) n.nodeValue = n.nodeValue.replace(MAIN_LABEL, ADS_LABEL);
          });
        });
      });
    })();
