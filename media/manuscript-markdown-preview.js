// Manuscript Markdown Preview — Comment Tooltip and Citation Popup Script
// Injected via markdown.previewScripts to show comment tooltips and
// citations' bibliography entries on hover

(function () {
  'use strict';

  // Create the tooltip element
  const tooltip = document.createElement('div');
  tooltip.className = 'manuscript-markdown-tooltip';
  tooltip.style.cssText = [
    'display: none',
    'position: fixed',
    'z-index: 10000',
    'max-width: 400px',
    'padding: 6px 10px',
    'border-radius: 4px',
    'font-size: 13px',
    'line-height: 1.4',
    'white-space: pre-wrap',
    'word-wrap: break-word',
    'pointer-events: none',
    'background: var(--vscode-editorHoverWidget-background, #2d2d30)',
    'color: var(--vscode-editorHoverWidget-foreground, #cccccc)',
    'border: 1px solid var(--vscode-editorHoverWidget-border, #454545)',
    'box-shadow: 0 2px 8px rgba(0,0,0,0.2)',
  ].join(';');
  if (document.body) {
    document.body.appendChild(tooltip);
  } else {
    document.addEventListener('DOMContentLoaded', function () {
      document.body.appendChild(tooltip);
    });
  }

  /** Collect data-comment values from the element and all ancestors (innermost first) */
  function collectComments(el) {
    var comments = [];
    var node = el;
    while (node && node !== document.body) {
      var comment = node.getAttribute && node.getAttribute('data-comment');
      if (comment) {
        comments.push(comment);
      }
      node = node.parentElement;
    }
    return comments;
  }

  // Use event delegation on the document for efficiency
  document.addEventListener('mouseover', function (e) {
    // Walk up from target to find the nearest element with data-comment
    var target = e.target;
    while (target && target !== document.body) {
      if (target.getAttribute && target.getAttribute('data-comment')) {
        break;
      }
      target = target.parentElement;
    }
    if (!target || target === document.body) return;
    // A citation's popup shows in its place, with these comments (see below)
    var cited = e.target.closest && e.target.closest('.manuscript-markdown-citation');
    if (cited && cited.querySelector('.manuscript-markdown-citation-popup')) return;

    var comments = collectComments(target);
    if (comments.length === 0) return;

    tooltip.textContent = comments.join('\n\u2500\u2500\u2500\n');
    tooltip.style.display = 'block';

    // Position near the element
    var rect = target.getBoundingClientRect();
    var tooltipRect = tooltip.getBoundingClientRect();
    var left = rect.left;
    var top = rect.bottom + 4;

    // Keep within viewport
    if (left + tooltipRect.width > window.innerWidth) {
      left = window.innerWidth - tooltipRect.width - 8;
    }
    if (left < 4) left = 4;
    if (top + tooltipRect.height > window.innerHeight) {
      top = rect.top - tooltipRect.height - 4;
    }

    tooltip.style.left = left + 'px';
    tooltip.style.top = top + 'px';
  });

  document.addEventListener('mouseout', function (e) {
    // Hide tooltip when leaving a data-comment element
    var related = e.relatedTarget;
    // Check if we're still within a data-comment element
    while (related && related !== document.body) {
      if (related.getAttribute && related.getAttribute('data-comment')) {
        return; // Still inside a commented element
      }
      related = related.parentElement;
    }
    tooltip.style.display = 'none';
  });

  // A citation's popup: its keys' bibliography entries, each with a link to
  // its line in the .bib file, which the preview's own link handling opens
  // there. The plugin writes it, hidden, in the citation
  // (.manuscript-markdown-citation-popup); this shows a copy by the
  // citation, which stays while the pointer is on the citation or on it, so
  // its links can be clicked.
  var citationPopup = document.createElement('div');
  citationPopup.className = 'manuscript-markdown-citation-hover';
  citationPopup.style.display = 'none';
  if (document.body) {
    document.body.appendChild(citationPopup);
  } else {
    document.addEventListener('DOMContentLoaded', function () {
      document.body.appendChild(citationPopup);
    });
  }
  var citationShown = null;
  var citationHideTimer = 0;

  function hideCitationPopup() {
    citationPopup.style.display = 'none';
    citationPopup.textContent = '';
    citationShown = null;
  }

  function keepCitationPopup() {
    if (citationHideTimer) {
      clearTimeout(citationHideTimer);
      citationHideTimer = 0;
    }
  }

  function showCitationPopup(citation) {
    keepCitationPopup();
    if (citationShown === citation) return;
    var content = citation.querySelector('.manuscript-markdown-citation-popup');
    if (!content) return;
    tooltip.style.display = 'none';
    citationPopup.textContent = '';
    // The comments on what holds the citation, which the tooltip would show
    // there, first: a comment on a highlight of the citation alone has no
    // other text to hover
    var comments = collectComments(citation);
    if (comments.length > 0) {
      var commentText = document.createElement('div');
      commentText.className = 'manuscript-markdown-citation-comments';
      commentText.textContent = comments.join('\n\u2500\u2500\u2500\n');
      citationPopup.appendChild(commentText);
    }
    for (var i = 0; i < content.childNodes.length; i++) {
      citationPopup.appendChild(content.childNodes[i].cloneNode(true));
    }
    // Each source a link here, outside the text, which the preview's own
    // link handling opens at its line (the page holds it as a span, as a
    // citation may be in a link's text)
    // The .bib file's commands too, as vscode: links the preview passes on
    var sources = citationPopup.querySelectorAll('[data-href]');
    for (var k = 0; k < sources.length; k++) {
      var link = document.createElement('a');
      link.className = sources[k].className;
      link.setAttribute('href', sources[k].getAttribute('data-href'));
      link.title = sources[k].title;
      link.textContent = sources[k].textContent;
      sources[k].parentNode.replaceChild(link, sources[k]);
    }
    citationPopup.style.display = 'block';
    citationShown = citation;
    var rect = citation.getBoundingClientRect();
    var popupRect = citationPopup.getBoundingClientRect();
    var left = rect.left;
    var top = rect.bottom + 4;
    if (left + popupRect.width > window.innerWidth) left = window.innerWidth - popupRect.width - 8;
    if (left < 4) left = 4;
    if (top + popupRect.height > window.innerHeight) top = Math.max(4, rect.top - popupRect.height - 4);
    citationPopup.style.left = left + 'px';
    citationPopup.style.top = top + 'px';
  }

  document.addEventListener('mouseover', function (e) {
    var target = e.target;
    if (!target || !target.closest) return;
    if (citationPopup.contains(target)) {
      keepCitationPopup();
      return;
    }
    var citation = target.closest('.manuscript-markdown-citation');
    if (citation) showCitationPopup(citation);
  });

  document.addEventListener('mouseout', function (e) {
    if (!citationShown) return;
    var related = e.relatedTarget;
    if (related && (citationPopup.contains(related) || citationShown.contains(related))) return;
    keepCitationPopup();
    citationHideTimer = setTimeout(hideCitationPopup, 300);
  });

  // Once a link in it is followed, or the page scrolls, it goes
  citationPopup.addEventListener('click', function (e) {
    if (e.target && e.target.closest && e.target.closest('a')) setTimeout(hideCitationPopup, 0);
  });
  window.addEventListener('scroll', function (e) {
    if (citationShown && !(e.target && e.target.nodeType === 1 && citationPopup.contains(e.target))) hideCitationPopup();
  }, true);

  // Color scheme support for alert callouts and blockquotes.
  // VS Code's built-in GFM alert renderer overrides our blockquote_open renderer,
  // so the markdown-it plugin injects a hidden marker element with a data attribute.
  // We read that marker here and add the color-scheme class to matching elements.
  // Note: no caching of the last scheme — after a preview refresh the entire DOM is
  // replaced with new elements that lack classes, so we must always apply them.
  function applyColorScheme() {
    var marker = document.querySelector('[data-manuscript-color-scheme]');
    var scheme = marker ? marker.dataset.manuscriptColorScheme : '';
    var alerts = document.querySelectorAll('.markdown-alert');
    for (var i = 0; i < alerts.length; i++) {
      // Remove any existing color-scheme-* class
      var classes = alerts[i].className.split(' ');
      for (var j = classes.length - 1; j >= 0; j--) {
        if (classes[j].indexOf('color-scheme-') === 0) {
          alerts[i].classList.remove(classes[j]);
        }
      }
      if (scheme) {
        alerts[i].classList.add('color-scheme-' + scheme);
      }
    }
    var blockquotes = document.querySelectorAll('blockquote:not(.markdown-alert)');
    for (var k = 0; k < blockquotes.length; k++) {
      var bqClasses = blockquotes[k].className.split(' ');
      for (var m = bqClasses.length - 1; m >= 0; m--) {
        if (bqClasses[m].indexOf('color-scheme-') === 0) {
          blockquotes[k].classList.remove(bqClasses[m]);
        }
      }
      if (scheme) {
        blockquotes[k].classList.add('color-scheme-' + scheme + '-blockquote');
      }
    }
  }

  // Run once on load, then watch for DOM changes (preview refreshes).
  // Use requestAnimationFrame to batch rapid MutationObserver callbacks.
  applyColorScheme();
  var rafPending = false;
  var observer = new MutationObserver(function() {
    if (!rafPending) {
      rafPending = true;
      requestAnimationFrame(function() {
        rafPending = false;
        applyColorScheme();
      });
    }
  });
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  } else {
    document.addEventListener('DOMContentLoaded', function() {
      observer.observe(document.body, { childList: true, subtree: true });
    });
  }
})();
