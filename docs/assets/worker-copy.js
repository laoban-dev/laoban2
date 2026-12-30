// GitHub Pages serves this guide over HTTPS, where the Clipboard API is available.
// Keep the original selectable code when clipboard access is unavailable or denied.
for (const code of document.querySelectorAll('pre code')) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Copy commands';
    button.style.marginBottom = '0.5rem';
    button.setAttribute('aria-label', 'Copy PowerShell commands in the next block');
    const status = document.createElement('span');
    status.setAttribute('role', 'status');
    status.style.marginLeft = '0.5rem';
    code.closest('pre').before(button, status);
    button.addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(code.textContent.replace(/\r?\n$/, ''));
            status.textContent = 'Copied';
        } catch {
            status.textContent = 'Could not copy. Select the commands manually.';
        }
    });
}
