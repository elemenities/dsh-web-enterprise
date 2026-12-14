/** Self-contained login document served before the Web application is available. */
/**
 * Render the login document without external assets.
 * @param error - optional failure message from a rejected attempt.
 * @returns complete HTML text.
 */
function renderLoginPage(error) {
	const notice = escapeHtml(error ?? "");
	return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>登录 · DeepSeek Harness</title>
<style>
  :root {
    color-scheme: light dark;
    --page: #f7f8fa;
    --card: #ffffff;
    --field: #ffffff;
    --text: #17181c;
    --secondary: #626872;
    --muted: #9298a2;
    --border: #e5e7eb;
    --hover: #f1f3f5;
    --brand: #4d6bfe;
    --brand-hover: #4059d9;
    --error: #d84a4a;
    --error-bg: #fff2f2;
    --shadow: 0 16px 48px rgba(20, 25, 38, .08);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 24px;
    background: var(--page);
    color: var(--text);
    font-family: "PingFang SC", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }
  .shell {
    width: min(100%, 420px);
  }
  .brand {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    margin-bottom: 24px;
    color: var(--text);
    font-size: 18px;
    font-weight: 650;
    letter-spacing: 0;
  }
  .mark {
    display: grid;
    width: 30px;
    height: 30px;
    place-items: center;
    border-radius: 9px;
    background: var(--text);
    color: var(--card);
    font-size: 14px;
    font-weight: 700;
  }
  .edition {
    padding: 2px 6px;
    border: 1px solid var(--border);
    border-radius: 5px;
    color: var(--secondary);
    font-size: 9px;
    font-weight: 600;
    line-height: 14px;
  }
  .card {
    padding: 32px;
    border: 1px solid var(--border);
    border-radius: 24px;
    background: var(--card);
    box-shadow: var(--shadow);
  }
  h1 {
    margin: 0;
    font-size: 22px;
    line-height: 30px;
    font-weight: 600;
    letter-spacing: 0;
  }
  .sub {
    margin: 6px 0 26px;
    color: var(--secondary);
    font-size: 13px;
    line-height: 20px;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 7px;
    margin-top: 16px;
    color: var(--secondary);
    font-size: 13px;
    font-weight: 500;
  }
  input {
    width: 100%;
    height: 42px;
    padding: 0 12px;
    border: 1px solid var(--border);
    border-radius: 10px;
    outline: none;
    background: var(--field);
    color: var(--text);
    font: inherit;
    font-size: 14px;
    transition: border-color .16s, box-shadow .16s;
  }
  input:hover { border-color: #cdd1d8; }
  input:focus {
    border-color: var(--brand);
    box-shadow: 0 0 0 3px rgba(77, 107, 254, .12);
  }
  .error {
    margin: 16px 0 0;
    padding: 9px 11px;
    border-radius: 9px;
    background: var(--error-bg);
    color: var(--error);
    font-size: 12px;
    line-height: 18px;
  }
  .error[hidden] { display: none; }
  button {
    width: 100%;
    height: 42px;
    margin-top: 24px;
    border: none;
    border-radius: 10px;
    background: var(--brand);
    color: #fff;
    font: inherit;
    font-size: 14px;
    font-weight: 500;
    cursor: pointer;
    transition: background .16s, transform .16s;
  }
  button:hover:not(:disabled) { background: var(--brand-hover); }
  button:active:not(:disabled) { transform: translateY(1px); }
  button:disabled { opacity: .62; cursor: default; }
  .foot {
    margin: 18px 0 0;
    color: var(--muted);
    font-size: 11px;
    line-height: 18px;
    text-align: center;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --page: #121419;
      --card: #1b1e24;
      --field: #15181d;
      --text: #eef0f4;
      --secondary: #b2b7c0;
      --muted: #767d89;
      --border: #30343c;
      --hover: #262a31;
      --brand-hover: #6d84ff;
      --error: #ff8d8d;
      --error-bg: #382326;
      --shadow: 0 20px 56px rgba(0, 0, 0, .28);
    }
  }
  @media (max-width: 480px) {
    body { padding: 18px; align-items: center; }
    .brand { margin-bottom: 18px; }
    .card { padding: 26px 22px; border-radius: 20px; }
  }
</style>
</head>
<body>
  <main class="shell">
    <div class="brand" aria-label="DeepSeek Harness Enterprise">
      <span class="mark">D</span>
      <span>deepseek harness</span>
      <span class="edition">ENTERPRISE</span>
    </div>
    <section class="card" aria-labelledby="title">
      <h1 id="title">欢迎回来</h1>
      <p class="sub">登录你的企业账户以继续使用 Harness</p>
      <form id="form" method="post" action="/login">
        <label for="username">用户名
          <input id="username" name="username" autocomplete="username" required autofocus>
        </label>
        <label for="password">密码
          <input id="password" name="password" type="password" autocomplete="current-password" required>
        </label>
        <p class="error" id="error" role="alert" aria-live="polite"${notice === "" ? " hidden" : ""}>${notice}</p>
        <button type="submit" id="submit">登录</button>
      </form>
      <p class="foot">账户访问权限由企业管理员配置</p>
    </section>
  </main>
<script>
  document.getElementById('form').addEventListener('submit', async (event) => {
    event.preventDefault()
    const button = document.getElementById('submit')
    const error = document.getElementById('error')
    button.disabled = true
    button.textContent = '正在登录…'
    error.hidden = true
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: document.getElementById('username').value,
          password: document.getElementById('password').value,
        }),
      })
      const body = await response.json().catch(() => ({}))
      if (response.status === 200 && body.authenticated === true) {
        try {
          const channel = new BroadcastChannel('dsh-enterprise-auth')
          try { channel.postMessage('changed') } finally { channel.close() }
        } catch {}
        location.replace('/')
        return
      }
      error.textContent = body.message || '登录失败，请稍后重试。'
      error.hidden = false
    } catch {
      error.textContent = '无法连接到服务，请稍后重试。'
      error.hidden = false
    } finally {
      button.disabled = false
      button.textContent = '登录'
    }
  })
<\/script>
</body>
</html>
`;
}

/** Escape one text node for inline HTML. */
function escapeHtml(text) {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

export { renderLoginPage };
