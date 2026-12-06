// Manuscript Markdown Preview — Comment Tooltip, Citation and Note Popup Script
// Injected via markdown.previewScripts to show comment tooltips, and
// citations' bibliography entries and notes' text on hover, and to move
// between a note and its references on a click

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
    // A citation's popup shows in its place, with these comments (see below),
    // as a note's reference's does
    var cited = e.target.closest && e.target.closest('.manuscript-markdown-citation');
    if (cited && cited.querySelector('.manuscript-markdown-citation-popup')) return;
    if (e.target.closest && noteOf(e.target.closest('.manuscript-markdown-footnote-ref'))) return;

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

  /** The note a reference refers to, where the page has it */
  function noteOf(reference) {
    var id = reference && reference.getAttribute('data-footnote');
    return id ? document.getElementById(id) : null;
  }

  // A citation's popup, or a note's reference's: the note's text
  function showCitationPopup(citation) {
    keepCitationPopup();
    if (citationShown === citation) return;
    var note = citation.classList.contains('manuscript-markdown-footnote-ref') ? noteOf(citation) : null;
    var content = note ? note.querySelector('.manuscript-markdown-footnote-body') : citation.querySelector('.manuscript-markdown-citation-popup');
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
    // No ID twice in the page, as a note's text, whose references have them
    // A reference keeps its ID as data, the reference a click on it came from
    var withIds = citationPopup.querySelectorAll('[id]');
    for (var d = 0; d < withIds.length; d++) {
      withIds[d].setAttribute('data-reference-id', withIds[d].id);
      withIds[d].removeAttribute('id');
    }
    // Measured at the left edge, where nothing narrows it, not where it was
    citationPopup.style.left = '0';
    citationPopup.style.maxHeight = '';
    citationPopup.style.display = 'block';
    citationShown = citation;
    var rect = citation.getBoundingClientRect();
    var popupRect = citationPopup.getBoundingClientRect();
    var left = rect.left;
    if (left + popupRect.width > window.innerWidth) left = window.innerWidth - popupRect.width - 8;
    if (left < 4) left = 4;
    // Below the citation, or above where only there it fits; where it fits
    // on neither side, as a long note, on the side with more room, no
    // taller than that room, scrolling, so the citation stays in view
    var below = window.innerHeight - rect.bottom - 8;
    var above = rect.top - 8;
    var height = popupRect.height;
    if (height > below && height > above) {
      height = Math.max(below, above);
      citationPopup.style.maxHeight = height + 'px';
    }
    var top = height <= below ? rect.bottom + 4 : Math.max(4, rect.top - height - 4);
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
    var citation = target.closest('.manuscript-markdown-citation, .manuscript-markdown-footnote-ref');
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

  // A note's reference goes to the note on a click, and the note's number
  // back to its reference, or, where it has several, offers each, with the
  // text around it. Each is a #link the preview follows without this too.
  var referenceMenu = document.createElement('div');
  referenceMenu.className = 'manuscript-markdown-footnote-menu';
  referenceMenu.setAttribute('role', 'menu');
  referenceMenu.setAttribute('aria-label', 'Go back to');
  // The note's number or arrow that opened the menu, which focus goes back
  // to as it closes, and the reference the last click came from, which the
  // menu starts on
  var menuOpener = null;
  var cameFrom = null;
  referenceMenu.style.display = 'none';
  if (document.body) {
    document.body.appendChild(referenceMenu);
  } else {
    document.addEventListener('DOMContentLoaded', function () {
      document.body.appendChild(referenceMenu);
    });
  }

  function hideReferenceMenu(refocus) {
    if (refocus && menuOpener && document.contains(menuOpener) && menuOpener.focus) menuOpener.focus({ preventScroll: true });
    referenceMenu.style.display = 'none';
    referenceMenu.textContent = '';
    menuOpener = null;
  }

  // `byKeyboard`, where a key, not the pointer, clicked, focus goes there too
  function goTo(el, byKeyboard) {
    hideCitationPopup();
    hideReferenceMenu();
    tooltip.style.display = 'none';
    el.scrollIntoView({ block: 'center' });
    // As on its link, so the keyboard goes on from it
    // or the link a reference in a link's text is in
    var link = byKeyboard && (el.tagName === 'A' ? el : el.querySelector('a') || el.closest('a'));
    if (link && link.focus) link.focus({ preventScroll: true });
    el.classList.remove('manuscript-markdown-footnote-target');
    // Once more from the start, where it was already shown
    void el.offsetWidth;
    el.classList.add('manuscript-markdown-footnote-target');
    setTimeout(function () { el.classList.remove('manuscript-markdown-footnote-target'); }, 1600);
  }

  /** The text before and after a reference, in its paragraph or other
   *  block, without popups' text or other references' numbers */
  function contextOf(reference) {
    var block = reference.closest('p, li, td, th, h1, h2, h3, h4, h5, h6, figcaption, dd, dt') || reference.parentNode;
    var copy = block.cloneNode(true);
    var mark = copy.querySelector('[id="' + reference.id + '"]');
    if (mark) mark.parentNode.replaceChild(document.createTextNode('\u0000'), mark);
    var hidden = copy.querySelectorAll('.manuscript-markdown-citation-popup, .manuscript-markdown-footnote-ref');
    for (var i = 0; i < hidden.length; i++) hidden[i].parentNode.removeChild(hidden[i]);
    var parts = copy.textContent.replace(/\s+/g, ' ').split('\u0000');
    var b = parts[0].replace(/^\s+/, ''), a = (parts[1] || '').replace(/\s+$/, '');
    return { before: b.length > 60 ? '\u2026' + b.slice(-60) : b, after: a.length > 30 ? a.slice(0, 30) + '\u2026' : a };
  }

  function showReferenceMenu(backref, references) {
    hideCitationPopup();
    referenceMenu.textContent = '';
    var heading = document.createElement('div');
    heading.className = 'manuscript-markdown-footnote-menu-heading';
    heading.textContent = 'Go back to';
    heading.setAttribute('aria-hidden', 'true');
    referenceMenu.appendChild(heading);
    for (var i = 0; i < references.length; i++) {
      var reference = document.getElementById(references[i]);
      if (!reference) continue;
      var context = contextOf(reference);
      var item = document.createElement('a');
      item.className = 'manuscript-markdown-footnote-menu-item';
      item.setAttribute('role', 'menuitem');
      item.setAttribute('href', '#' + references[i]);
      item.setAttribute('data-reference', references[i]);
      item.appendChild(document.createTextNode(context.before));
      var mark = document.createElement('sup');
      mark.textContent = reference.textContent;
      item.appendChild(mark);
      item.appendChild(document.createTextNode(context.after));
      referenceMenu.appendChild(item);
    }
    referenceMenu.style.display = 'block';
    var rect = backref.getBoundingClientRect();
    var menuRect = referenceMenu.getBoundingClientRect();
    var left = rect.left;
    var top = rect.bottom + 4;
    if (left + menuRect.width > window.innerWidth) left = window.innerWidth - menuRect.width - 8;
    if (left < 4) left = 4;
    if (top + menuRect.height > window.innerHeight) top = Math.max(4, rect.top - menuRect.height - 4);
    referenceMenu.style.left = left + 'px';
    referenceMenu.style.top = top + 'px';
    menuOpener = backref;
    var first = (cameFrom && referenceMenu.querySelector('[data-reference="' + cameFrom + '"]')) || referenceMenu.querySelector('a');
    if (first && first.focus) {
      first.focus({ preventScroll: true });
      // In view in the menu, where it scrolls
      if (first.scrollIntoView) first.scrollIntoView({ block: 'nearest' });
    }
  }

  // Before the preview's own handling of links, which would follow the #link
  window.addEventListener('click', function (e) {
    var target = e.target;
    if (!target || !target.closest) return;
    var item = target.closest('.manuscript-markdown-footnote-menu-item');
    if (item) {
      e.preventDefault();
      e.stopPropagation();
      var picked = document.getElementById(item.getAttribute('data-reference'));
      if (picked) goTo(picked, !e.detail);
      return;
    }
    if (!referenceMenu.contains(target)) hideReferenceMenu();
    var reference = target.closest('.manuscript-markdown-footnote-ref');
    var note = noteOf(reference);
    if (note) {
      e.preventDefault();
      e.stopPropagation();
      cameFrom = reference.id || reference.getAttribute('data-reference-id') || null;
      goTo(note, !e.detail);
      return;
    }
    var backref = target.closest('.manuscript-markdown-footnote-backref');
    if (!backref) return;
    var references = (backref.getAttribute('data-references') || '').split(' ').filter(function (id) { return document.getElementById(id); });
    if (references.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (references.length === 1) goTo(document.getElementById(references[0]), !e.detail);
    else showReferenceMenu(backref, references);
  }, true);

  document.addEventListener('keydown', function (e) {
    if (referenceMenu.style.display === 'none') return;
    if (e.key === 'Escape') {
      hideReferenceMenu(true);
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    var items = referenceMenu.querySelectorAll('a');
    var at = Array.prototype.indexOf.call(items, document.activeElement);
    var next = items[(at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  });
  window.addEventListener('scroll', function (e) {
    if (referenceMenu.style.display !== 'none' && !(e.target && e.target.nodeType === 1 && referenceMenu.contains(e.target))) hideReferenceMenu();
  }, true);
  // A new render of the page, whose references the menu may no longer name
  window.addEventListener('vscode.markdown.updateContent', function () {
    hideReferenceMenu();
    hideCitationPopup();
  });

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
