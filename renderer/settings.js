const $ = (id) => document.getElementById(id);
async function load() {
  const s = await window.jarvis.settings.get();
  $('model').value = s.model;
  $('speak').checked = s.speak;
  $('cam').checked = s.showCamera;
  $('dir').textContent = s.dataDir;
  $('wake').checked = s.wakeWord;
  $('calendar').value = s.calendar;
  $('email').value = s.email;
  $('notionPage').value = s.notionPage;
  $('notionStatus').innerHTML = s.hasNotionToken && s.notionPage ? '<span class="ok">Notion connected.</span>' : s.hasNotionToken ? '<span class="warn">Add the page link too.</span>' : 'Not connected.';
  $('inkStatus').innerHTML = s.handwritingSamples
    ? `<span class="ok">${s.handwritingSamples} samples of your handwriting.</span> Add more any time: tray menu → Train my handwriting.`
    : '<span class="warn">Jarvis hasn\'t seen your handwriting yet.</span> Tray menu → Train my handwriting (about two minutes).';
  $('keyStatus').innerHTML = s.hasSavedKey
    ? `<span class="ok">A key is saved${s.keyEncrypted ? ', encrypted with your system keychain' : ''}.</span>`
    : s.hasEnvKey ? '<span class="ok">Using the credentials from your environment / ant login.</span>'
    : '<span class="warn">No key yet: voice notes and app control work offline; reminders, questions and handwriting need Claude.</span>';
}
$('save').onclick = async () => {
  const change = { model: $('model').value, speak: $('speak').checked, showCamera: $('cam').checked,
    wakeWord: $('wake').checked, calendar: $('calendar').value, email: $('email').value, notionPage: $('notionPage').value };
  if ($('clearNotion').checked) { change.notionToken = null; change.notionPage = ''; }
  else if ($('notionToken').value.trim()) change.notionToken = $('notionToken').value.trim();
  if ($('clearInk').checked) change.clearHandwriting = true;
  if ($('clearKey').checked) change.apiKey = null;
  else if ($('key').value.trim()) change.apiKey = $('key').value.trim();
  await window.jarvis.settings.set(change);
  $('key').value = '';
  $('clearKey').checked = false;
  $('notionToken').value = '';
  $('clearNotion').checked = false;
  $('clearInk').checked = false;
  $('saved').style.opacity = 1;
  setTimeout(() => ($('saved').style.opacity = 0), 1500);
  load();
};
load();
