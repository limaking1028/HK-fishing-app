const BUCKET = 'community-story-covers';
const categories = ['難忘魚獲', '出海經歷', '新手成長', '釣魚心得'];
const areas = ['香港','秘點','中西區','灣仔','東區','南區','油尖旺','深水埗','九龍城','黃大仙','觀塘','荃灣','屯門','元朗','北區','大埔','西貢','沙田','葵青','離島','魚排','碼頭','馬灣','大澳','石澳','大美督','港珠橋墩','流浮山蠔排','其他'];
const aiImageNotices = [
  ['', '沒有（預設）'],
  ['partial', '作者提供照片不足，部分以AI圖片還原場景'],
  ['full', '作者沒有提供照片，以AI圖片還原場景']
];

function element(tag, properties, ...children) {
  const el = Object.assign(document.createElement(tag), properties);
  el.append(...children);
  return el;
}
function button(label, onclick) {
  return element('button', {type:'button', className:'btn', onclick}, label);
}

async function uploadImage(bucket, input) {
  const file = input.files[0];
  if (!file) return input.dataset.path || null;
  if (!file.type.startsWith('image/')) throw Error('請選擇相片檔案。');
  if (file.size > 10 * 1024 * 1024) throw Error('每張相片上限為 10 MB。');
  let bitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw Error('無法讀取相片，請選擇其他圖片。'); }
  const canvas = document.createElement('canvas');
  try {
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  } finally { bitmap.close(); }
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  if (!blob) throw Error('未能轉換相片。');
  const path = crypto.randomUUID() + '.jpg';
  const {error} = await bucket.upload(path, blob, {contentType:'image/jpeg'});
  if (error) throw error;
  // Retain successful uploads when retrying a partial save.
  input.dataset.path = path;
  input.required = false;
  input.value = '';
  return path;
}

export function renderStories({main, stories, header, rpc, db, safeImg, ask, toast, reload}) {
  main.innerHTML = header('釣友故事');
  const list = element('section', {className:'card'});
  const editor = element('section', {});
  main.append(list, editor);
  const bucket = db.storage.from(BUCKET);
  list.append(button('新增故事', () => edit({})));
  for (const story of stories) {
    const row = element('div', {className:'story-list-row'}, element('strong', {}, story.title),
      story.is_published ? '已發佈' : '草稿', button('編輯', () => edit(story)));
    row.dataset.centerId=story.id;
    if (story.is_published) row.append(button('下架', async event => {
      const target = event.currentTarget;
      if (!await ask({title:'下架故事？', body:story.title, ok:'下架'})) return;
      target.disabled = true;
      try {
        await rpc('community_admin_unpublish', {p_id:story.id});
        if (list.isConnected) await reload();
      } catch (error) { toast(error.message); }
      finally { target.disabled = false; }
    }));
    list.append(row);
  }

  function edit(story) {
    const form = element('form', {className:'card story-editor'});
    const group = element('fieldset', {});
    form.append(group);
    editor.replaceChildren(form);
    let id = story.id || null;
    group.append(element('h2', {}, id ? '編輯故事' : '新增故事'));
    if (id) group.append(element('small', {}, 'ID ' + id + ' · 期數 ' + (story.issue_no ?? '—') +
      ' · 建立 ' + story.created_at + ' · 首次發佈 ' + (story.published_at || '—')));
    const label = (text, control) => element('label', {}, text, control);
    function input(name, caption, props = {}) {
      const el = element('input', {type:'text', name, value:story[name] ?? '', ...props});
      group.append(label(caption, el));
      return el;
    }
    function select(name, caption, values) {
      const el = element('select', {name});
      values.forEach(value => el.add(new Option(value, value, false, value === story[name])));
      group.append(label(caption, el));
    }
    function textarea(name, caption, required = false) {
      const el = element('textarea', {name, rows:4, required, value:story[name] || ''});
      group.append(label(caption, el));
      return el;
    }
    function imageField(parent, name, caption, path) {
      const field = element('input', {type:'file', name, accept:'image/*', required:name === 'photo' && !path});
      field.dataset.path = path || '';
      parent.append(label(caption, field));
      return field;
    }
    input('title', '標題', {required:true, maxLength:120});
    select('category', '分類', categories);
    input('author_nickname', '作者暱稱', {required:true, maxLength:50});
    const cover = imageField(group, 'cover', '封面相片', story.cover_path);
    textarea('pull_quote', '引言');
    const body = textarea('body', '內文', true);
    group.append(element('small', {}, '喺內文獨立一行打 [相1] 就會喺嗰度顯示第 1 張相'));
    const photos = element('div', {});
    const more = button('新增相片', () => addPhoto({}));
    group.append(photos, more);
    function renumber() {
      Array.from(photos.children).forEach((row, i) => {
        row.querySelector('legend').textContent = '相' + (i + 1);
        row.querySelector('button').textContent = '插入 [相' + (i + 1) + ']';
      });
      more.disabled = photos.children.length >= 6;
    }
    function addPhoto(photo) {
      const row = element('fieldset', {className:'story-row'}, element('legend', {}));
      imageField(row, 'photo', '內文相片', photo.path);
      row.append(label('圖說', element('input', {type:'text', name:'caption', maxLength:200, value:photo.caption || ''})));
      const number = () => Array.from(photos.children).indexOf(row) + 1;
      row.append(button('插入', () => {
        const start = body.selectionStart, end = body.selectionEnd;
        const before = start && body.value[start - 1] !== '\n' ? '\n' : '';
        const after = body.value[end] !== '\n' ? '\n' : '';
        body.setRangeText(before + '[相' + number() + ']' + after, start, end, 'end');
        body.focus();
      }), button('移除相片', () => {
        const removed = number();
        body.value = body.value.split(/\r\n|[\r\n]/).flatMap(line => {
          const match = /^\[相([1-6])\]$/.exec(line);
          if (!match || Number(match[1]) < removed) return [line];
          return Number(match[1]) === removed ? [] : ['[相' + (Number(match[1]) - 1) + ']'];
        }).join('\n');
        row.remove();
        renumber();
      }));
      photos.append(row);
      renumber();
    }
    (story.photos || []).forEach(addPhoto);
    input('species', '魚種');
    input('weight_kg', '重量（kg）', {type:'number', min:'0', step:'any'});
    select('public_area', '地區', areas);
    input('method', '釣法');
    const qa = element('div', {});
    function addQA(pair) {
      const row = element('fieldset', {className:'story-row'}, element('legend', {}, '訪問 Q&A'),
        label('問題', element('input', {type:'text', name:'question', required:true, value:pair.question || ''})),
        label('答案', element('textarea', {name:'answer', required:true, value:pair.answer || ''})));
      row.append(button('移除問答', () => row.remove()));
      qa.append(row);
    }
    group.append(qa, button('新增問答', () => addQA({})));
    (story.qa || []).forEach(addQA);
    const featured = element('input', {type:'checkbox', name:'is_featured', checked:!!story.is_featured});
    const consent = element('input', {type:'checkbox', name:'consent'});
    const aiNoticeValue = story.ai_image_notice === 'partial' || story.ai_image_notice === 'full' ? story.ai_image_notice : '';
    const aiNotice = element('fieldset', {className:'story-row story-radio'}, element('legend', {}, 'AI 圖片聲明'));
    for (const [value, text] of aiImageNotices) {
      aiNotice.append(element('label', {className:'check'},
        element('input', {type:'radio', name:'ai_image_notice', value, checked:value === aiNoticeValue}),
        element('span', {}, text)));
    }
    const status = element('p', {role:'alert'});
    group.append(element('label', {className:'check'}, featured, ' 本週精選'),
      element('label', {className:'check'}, consent, ' 已取得作者同意使用文字同相片'), aiNotice, status);
    const actions = element('div', {className:'row'});
    if (!story.is_published) actions.append(element('button', {className:'btn', type:'submit', value:'draft'}, '儲存草稿'));
    actions.append(element('button', {className:'btn pri', type:'submit', value:'publish'},
      story.is_published ? '更新已發佈故事' : '發佈故事'));
    group.append(actions);
    form.elements.title.focus();

    const existing = [...form.querySelectorAll('[data-path]')].filter(el => el.dataset.path);
    if (existing.length) bucket.createSignedUrls([...new Set(existing.map(el => el.dataset.path))], 600).then(({data}) => {
      if (!form.isConnected) return;
      for (const el of existing) {
        const url = data?.find(item => item.path === el.dataset.path)?.signedUrl;
        if (safeImg(url)) el.after(element('img', {src:url, alt:'目前相片'}));
      }
    }).catch(() => {});

    form.onsubmit = async event => {
      event.preventDefault();
      const published = story.is_published || event.submitter?.value === 'publish';
      if (published && !consent.checked) {
        status.textContent = '發佈前請確認已取得作者同意。';
        consent.focus();
        return;
      }
      if (published && !cover.dataset.path && !cover.files.length) {
        status.textContent = '發佈前請選擇封面相片。';
        cover.focus();
        return;
      }
      for (const field of form.querySelectorAll('input[type=text][required], textarea[required]')) {
        if (!field.value.trim()) {
          status.textContent = '請填寫' + field.labels[0].firstChild.textContent.trim() + '。';
          field.focus();
          return;
        }
      }
      if (group.disabled) return;
      group.disabled = true;
      status.textContent = '儲存中…';
      try {
        const fields = form.elements;
        const payload = Object.fromEntries(['title','category','author_nickname','pull_quote','body','species','public_area','method']
          .map(name => [name, fields[name].value]));
        payload.weight_kg = fields.weight_kg.value === '' ? null : fields.weight_kg.valueAsNumber;
        const notice = fields.ai_image_notice.value;
        payload.ai_image_notice = notice === 'partial' || notice === 'full' ? notice : null;
        payload.is_featured = featured.checked;
        payload.is_published = published;
        payload.qa = [...qa.children].map(row => ({question:row.elements.question.value, answer:row.elements.answer.value}));
        payload.cover_path = await uploadImage(bucket, cover);
        payload.photos = [];
        for (const row of photos.children) {
          const path = await uploadImage(bucket, row.elements.photo);
          payload.photos.push({path, caption:row.elements.caption.value});
        }
        id = await rpc('community_admin_story_save', {p_story:payload, p_id:id});
        toast(published ? '故事已發佈' : '草稿已儲存');
        if (form.isConnected) await reload();
      } catch (error) { status.textContent = error.message || '儲存失敗，請再試。'; }
      finally { group.disabled = false; }
    };
  }
}
