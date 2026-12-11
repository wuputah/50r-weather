const announcements = document.getElementById('a');
const saveButton = document.getElementById('save');
const statusEl = document.getElementById('status');

fetch('/api/announcements')
  .then((res) => res.json())
  .then((text) => {
    announcements.value = text;
  });

saveButton.onclick = async () => {
  try {
    const res = await fetch('/api/announcements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(announcements.value),
    });
    statusEl.textContent = res.ok ? 'Saved' : 'Save failed';
  } catch (err) {
    statusEl.textContent = 'Save failed';
  }
};
