const $ = (selector) => document.querySelector(selector);

// Theme. The saved theme is applied by a small script in each page's <head>.
const themeButton = $('#theme');
const isLight = () => document.documentElement.dataset.theme === 'light';
const labelTheme = () => {
    themeButton.title = `Switch to ${isLight() ? 'dark' : 'light'} theme`;
    themeButton.setAttribute('aria-label', themeButton.title);
};
themeButton.addEventListener('click', () => {
    const theme = isLight() ? 'dark' : 'light';
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('theme', theme); } catch { /* storage can be blocked */ }
    labelTheme();
});
labelTheme();

$('#year').textContent = new Date().getFullYear();

// Contact form
const contactForm = $('#mail');
if (contactForm) {
    contactForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const button = contactForm.querySelector('button');
        const note = contactForm.querySelector('.note');
        button.disabled = true;
        button.textContent = 'Sending…';
        note.textContent = '';
        try {
            const response = await fetch(contactForm.action, {
                method: 'POST',
                body: new FormData(contactForm),
                headers: { Accept: 'application/json' }
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            contactForm.reset();
            note.textContent = "Thanks, your message was sent. I'll reply soon.";
        } catch (err) {
            console.error('Contact form failed:', err);
            note.textContent = "Your message wasn't sent. Please try again, or message me on WhatsApp or Telegram.";
        } finally {
            button.disabled = false;
            button.textContent = 'Send message';
        }
    });
}

// Ask Damien
const ASK_URL = 'https://ask-damien.yellow-glitter-8c53.workers.dev/ask';
const LINK_HOSTS = ['alleyne.dev', 'bankinginbim.com'];
const LINK_PREFIXES = ['github.com/d-alleyne', 'linkedin.com/in/damienalleyne'];

function isSafeLink(href) {
    try {
        const url = new URL(href);
        const host = url.hostname.replace(/^www\./, '');
        return LINK_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))
            || LINK_PREFIXES.some((p) => `${host}${url.pathname}`.startsWith(p));
    } catch {
        return false;
    }
}

// Turns the assistant's markdown into HTML. Input is escaped first.
function formatAnswer(text) {
    const link = (href, label) => isSafeLink(href)
        ? `<a href="${href}" target="_blank" rel="noopener">${label}</a>` : label;

    let html = text
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
        .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, href) => link(href, label))
        .replace(/(^|[\s(])(https?:\/\/[^\s)<]*[^\s)<.,;:!?])/g, (_, before, href) => before + link(href, href));

    html = html.replace(/((?:^\|.+\|$\n?)+)/gm, (block) => {
        const rows = block.trim().split('\n').filter((row) => !/^\|[\s\-:|]+\|$/.test(row));
        if (rows.length < 2) return block;
        const cells = (row, tag) => row.split('|').slice(1, -1).map((c) => `<${tag}>${c.trim()}</${tag}>`).join('');
        return `<div class="scroll"><table>${rows.map((row, i) => `<tr>${cells(row, i ? 'td' : 'th')}</tr>`).join('')}</table></div>\n`;
    });

    html = html
        .replace(/^---+$/gm, '<hr>')
        .replace(/^#{1,6}\s+(.+)$/gm, '<h2>$1</h2>')
        .replace(/^\s*[*\-•]\s+(.+)$/gm, '<li>$1</li>')
        .replace(/((?:<li>.*<\/li>\n?)+)/g, '<ul>$1</ul>\n')
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/\*(.+?)\*/g, '<em>$1</em>')
        .replace(/`([^`]+)`/g, '<code>$1</code>');

    const isBlock = /^<(ul|h2|hr|div)/;
    return html.split(/\n+/).filter((line) => line.trim()).reduce((out, line) => {
        const inList = /^<\/?(ul|li)/.test(line) || isBlock.test(line);
        return out + (inList ? line : `<p>${line}</p>`);
    }, '');
}

const askForm = $('#chat');
if (askForm) {
    const MODES = {
        question: { label: 'Your question', button: 'Ask', rows: 3, max: 2000 },
        job: { label: 'Job description', button: 'Compare', rows: 10, max: 5000 }
    };
    const log = $('#answers');
    const chips = $('.chips');
    const note = askForm.querySelector('.note');
    const button = askForm.querySelector('button');
    const modeButtons = document.querySelectorAll('[data-mode]');
    const controls = [button, ...modeButtons, ...chips.children];
    const history = [];
    let mode = 'question';
    const box = askForm.querySelector('textarea');
    const drafts = { question: '', job: '' };

    const setMode = (next) => {
        drafts[mode] = box.value;
        mode = next;
        const settings = MODES[mode];
        box.value = drafts[mode];
        box.rows = settings.rows;
        askForm.querySelector('label span').textContent = settings.label;
        button.textContent = settings.button;
        chips.hidden = mode === 'job';
        note.textContent = '';
        modeButtons.forEach((b) => b.setAttribute('aria-pressed', b.dataset.mode === mode));
    };

    const addMessage = (className, text) => {
        const el = document.createElement('div');
        el.className = `msg ${className}`;
        el.textContent = text;
        log.append(el);
        return el;
    };

    // Reads the worker's event stream and draws the answer as it arrives.
    const readStream = async (response, el) => {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let answer = '';
        for (;;) {
            const { done, value } = await reader.read();
            if (done) return answer;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop();
            for (const line of lines) {
                if (!line.startsWith('data: ') || line === 'data: [DONE]') continue;
                const data = JSON.parse(line.slice(6));
                if (data.error) throw new Error(data.error);
                if (!data.token) continue;
                answer += data.token;
                el.classList.remove('wait');
                el.innerHTML = formatAnswer(answer);
            }
        }
    };

    const ask = async (text) => {
        const isJob = mode === 'job';
        const asked = addMessage('mine', isJob ? 'Compare this job with your experience.' : text);
        const reply = addMessage('wait', 'Writing an answer…');
        log.setAttribute('aria-busy', 'true');
        controls.forEach((c) => { c.disabled = true; });
        note.textContent = '';
        asked.scrollIntoView({ block: 'start' });

        try {
            const response = await fetch(ASK_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ question: text, is_jd: isJob, history: history.slice(-6) }),
                signal: AbortSignal.timeout(60000)
            });
            if (response.status === 429) {
                reply.textContent = "You've reached the limit of 10 questions an hour. Please try again later.";
                return;
            }
            if (!response.ok) throw new Error(`HTTP ${response.status}`);

            let answer;
            if ((response.headers.get('content-type') || '').includes('text/event-stream')) {
                answer = await readStream(response, reply);
            } else {
                answer = (await response.json()).answer;
                if (answer) reply.innerHTML = formatAnswer(answer);
            }
            if (!answer) throw new Error('Empty answer');
            history.push({ role: 'user', content: text }, { role: 'assistant', content: answer });
            box.value = '';
        } catch (err) {
            console.error('Ask Damien failed:', err);
            const failed = "I couldn't get a full answer. Please try again, or message me from the homepage.";
            if (reply.classList.contains('wait')) reply.textContent = failed;
            else addMessage('wait', failed);
        } finally {
            reply.classList.remove('wait');
            log.removeAttribute('aria-busy');
            controls.forEach((c) => { c.disabled = false; });
        }
    };

    modeButtons.forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
    for (const chip of chips.children) chip.addEventListener('click', () => ask(chip.textContent));
    askForm.addEventListener('submit', (e) => {
        e.preventDefault();
        if (button.disabled) return;
        const text = box.value.trim();
        const { max } = MODES[mode];
        if (!text) return;
        if (text.length > max) {
            note.textContent = `That's ${text.length.toLocaleString()} characters. The limit is ${max.toLocaleString()}, so please shorten it.`;
            return;
        }
        ask(text);
    });
    box.addEventListener('keydown', (e) => {
        if (mode === 'question' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            askForm.requestSubmit();
        }
    });
}
