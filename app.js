const app = document.querySelector("#app");
const state = { user:null, courses:[], progress:null, certificates:[], certificateError:"", route:"home", proctoringCourse:null, activeLesson:null, pendingCourseId:null, authEmail:"", authPurpose:"login", authName:"", lessonDrafts:{}, lessonRunPassed:{}, lessonQuizAnswers:{}, reviews:null, avatarDraft:undefined };
let activeCppRun = null;
let messageRefreshTimer = null;
let messageSearchTimer = null;
let activeMessagePeer = null;

const $ = (sel, root=document) => root.querySelector(sel);

async function api(path, options={}) {
  const res = await fetch(path, {headers:{"Content-Type":"application/json"}, ...options});
  const data = await res.json();
  if(!res.ok) throw new Error(data.error || "Ошибка запроса");
  return data;
}

function esc(v=""){ return String(v).replace(/[&<>"']/g, c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"})[c]); }
function statusLabel(s){ return s==="completed"?"Завершён":s==="in-progress"?"В процессе":"Не начат"; }

function formatProfileDate(value){
  const date=new Date(value);
  return Number.isNaN(date.getTime())?"":date.toLocaleString("ru-RU",{day:"numeric",month:"short",year:"numeric"});
}

function formatProfileDateTime(value){
  const date=new Date(value);
  return Number.isNaN(date.getTime())?"Время неизвестно":date.toLocaleString("ru-RU",{day:"numeric",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit"});
}

function setProfileAvatarPreview(value,name=state.user?.name||"Ученик"){
  const preview=$("#profileAvatarPreview");
  if(!preview)return;
  preview.replaceChildren();
  if(value){
    const image=document.createElement("img");
    image.src=value;
    image.alt=`Фото профиля ${name}`;
    preview.append(image);
  }else{
    const initial=document.createElement("span");
    initial.className="avatar-fallback";
    initial.textContent=(name[0]||"У").toUpperCase();
    preview.append(initial);
  }
}

function fileAsDataUrl(file){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>typeof reader.result==="string"?resolve(reader.result):reject(new Error("Не удалось прочитать файл."));
    reader.onerror=()=>reject(new Error("Не удалось прочитать файл."));
    reader.readAsDataURL(file);
  });
}

async function prepareAvatar(file){
  if(!["image/jpeg","image/png","image/webp"].includes(file.type)){
    throw new Error("Подойдут изображения JPG, PNG или WebP.");
  }
  if(file.size>12*1024*1024)throw new Error("Исходное фото должно быть меньше 12 МБ.");
  const source=await fileAsDataUrl(file);
  const image=await new Promise((resolve,reject)=>{
    const loaded=new Image();
    loaded.onload=()=>resolve(loaded);
    loaded.onerror=()=>reject(new Error("Файл не удалось открыть как изображение."));
    loaded.src=source;
  });
  const scale=Math.min(1,512/Math.max(image.naturalWidth,image.naturalHeight));
  const canvas=document.createElement("canvas");
  canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));
  canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
  const context=canvas.getContext("2d");
  if(!context)throw new Error("Браузер не смог обработать изображение.");
  context.fillStyle="#ffffff";
  context.fillRect(0,0,canvas.width,canvas.height);
  context.drawImage(image,0,0,canvas.width,canvas.height);
  const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",.82));
  if(!blob)throw new Error("Не удалось подготовить фото для загрузки.");
  if(blob.size>500_000)throw new Error("Фото не удалось сжать до 500 КБ. Выберите изображение поменьше.");
  return fileAsDataUrl(blob);
}

async function init(){
  state.courses=await api("/api/courses");
  try { const me=await api("/api/me"); state.user=me.user; } catch {}
  if(state.user){
    await refreshProgress();
    await refreshCertificates().catch(error=>{state.certificateError=error.message;});
    state.courses=await api("/api/courses");
  }
  updateUser();
  const [name,id]=(location.hash||"#home").slice(1).split("/");
  route(name,id);
}

function updateUser(){
  const u=state.user;
  $("#authButton").textContent=u?"Выйти":"Войти";
  $("#sideName").textContent=u?u.name:"Ученик";
  const avatar=$("#sideAvatar");
  avatar.replaceChildren();
  if(u?.avatarData){
    const image=document.createElement("img");
    image.src=u.avatarData;
    image.alt="";
    avatar.append(image);
  }else avatar.textContent=u?(u.name[0]||"У").toUpperCase():"У";
  $(".admin-only").hidden=!u || u.role!=="admin";
  if(u && u.role==="admin") $("#sideRole").textContent="Администратор";
  else $("#sideRole").textContent=u?(u.email||"Ученик"):"Гость";
  $("#sideProgress").textContent=(state.progress?.percent||0)+"%";
  $("#sideProgressBar").style.width=(state.progress?.percent||0)+"%";
}

async function refreshProgress(){
  try { state.progress=await api("/api/progress"); }
  catch { state.progress=null; }
}

function updateLessonCompletionUi(courseId,lessonId){
  const course=state.courses.find(item=>item.id===courseId);
  const checks=course?.lessonChecks?.[lessonId]||{};
  const summary=`Практика: ${checks.practicePassed?"выполнена":"не выполнена"} · тест: ${checks.quizPassed?"пройден":"не пройден"}`;
  document.querySelectorAll(`[data-lesson-check-status="${courseId}-${lessonId}"]`).forEach(element=>element.textContent=summary);
  const button=$(`[data-complete-lesson="${lessonId}"][data-course-id="${courseId}"]`);
  const completed=course?.completedLessons?.includes(lessonId)||false;
  if(button)button.disabled=!completed&&!(checks.practicePassed&&checks.quizPassed);
}

async function recordLessonCheck(courseId,lessonId,checkType,passed=true){
  if(!state.user)throw new Error("Войдите, чтобы сохранить результат урока.");
  const result=await api("/api/lesson-check",{method:"POST",body:JSON.stringify({courseId,lessonId,checkType,passed})});
  const course=state.courses.find(item=>item.id===courseId);
  if(course){
    course.lessonChecks||={};
    course.lessonChecks[lessonId]=result.checks;
  }
  updateLessonCompletionUi(courseId,lessonId);
  return result.checks;
}

async function refreshCertificates(){
  const data=await api("/api/certificates");
  if(!Array.isArray(data.certificates))throw new Error("Сервер вернул некорректный список сертификатов.");
  state.certificates=data.certificates;
  state.certificateError="";
}

function setActive(route){
  document.querySelectorAll(".nav-item").forEach(n=>n.classList.toggle("active",n.dataset.route===route));
  const names={home:"Главная",courses:"Все курсы","my-courses":"Мои курсы",messages:"Сообщения",achievements:"Достижения",profile:"Личный кабинет",admin:"Администрирование",course:"Страница курса"};
  $("#breadcrumbs").textContent=names[route]||"Главная";
  state.route=route;
}

function route(name, id){
  stopLessonRunner();
  stopMessageRefresh();
  if(name==="lab"||name==="practice"){name="courses";id=undefined;}
  if(name==="certificates")name="achievements";
  const courseRequiresLogin=name==="course"&&!state.user;
  if(courseRequiresLogin){
    const requestedCourseId=Number(id);
    state.pendingCourseId=state.courses.some(course=>course.id===requestedCourseId)?requestedCourseId:null;
    name="courses";
    id=undefined;
  }
  if(state.proctoringCourse&&!(name==="course"&&Number(id)===state.proctoringCourse))state.proctoringCourse=null;
  state.route=name;
  location.hash=name+(id?"/"+id:"");
  setActive(name);
  if(name==="home") renderHome();
  if(name==="courses" || name==="my-courses") renderCourses(name==="my-courses");
  if(name==="course"){
    const courseId=Number(id);
    renderCourse(courseId);
    if(state.user?.role==="student" && state.courses.some(course=>course.id===courseId)){
      api("/api/course-visit",{method:"POST",body:JSON.stringify({courseId})})
        .catch(error=>toast(`Не удалось сохранить посещение курса: ${error.message}`));
    }
  }
  if(name==="achievements") renderAchievements();
  if(name==="messages") renderMessages();
  if(name==="profile") renderProfile();
  if(name==="admin") renderAdmin();
  if(courseRequiresLogin&&state.pendingCourseId!==null)openAuth("login");
  updateSiteAiContext();
  $("#sidebar").classList.remove("open");
  window.scrollTo({top:0,behavior:"smooth"});
}

function stopMessageRefresh(){
  if(messageRefreshTimer){clearInterval(messageRefreshTimer);messageRefreshTimer=null;}
  if(messageSearchTimer){clearTimeout(messageSearchTimer);messageSearchTimer=null;}
  activeMessagePeer=null;
}

async function refreshMessageThreads(){
  const list=$("#messageThreads");
  if(!list||!state.user)return;
  try{
    const data=await api("/api/messages");
    if(!$("#messageThreads"))return;
    list.innerHTML=data.threads.length?data.threads.map(thread=>`<button type="button" class="message-contact" data-open-message="${thread.id}" data-peer-name="${esc(thread.name)}"><span class="message-contact-avatar">${esc((thread.name[0]||"У").toUpperCase())}</span><span class="message-contact-copy"><strong>${esc(thread.name)}</strong><small>${esc(thread.lastMessage)}</small></span>${thread.unreadCount?`<span class="message-unread">${thread.unreadCount}</span>`:""}</button>`).join("")
      :'<p class="message-empty-list">Пока нет переписок. Найди ученика по имени выше.</p>';
  }catch(error){
    if(list)list.innerHTML=`<p class="message-error" role="alert">Не удалось загрузить диалоги: ${esc(error.message)}</p>`;
  }
}

async function searchMessageContacts(query){
  const results=$("#messageSearchResults");
  if(!results||!state.user)return;
  const term=query.trim();
  if(!term){results.innerHTML='<p class="message-search-hint">Введи имя ученика, чтобы найти его.</p>';return;}
  results.innerHTML='<p class="message-search-hint">Ищем учеников…</p>';
  try{
    const data=await api(`/api/message-contacts?q=${encodeURIComponent(term)}`);
    if(!$("#messageSearchResults"))return;
    results.innerHTML=data.contacts.length?data.contacts.map(contact=>`<button type="button" class="message-contact" data-open-message="${contact.id}" data-peer-name="${esc(contact.name)}"><span class="message-contact-avatar">${esc((contact.name[0]||"У").toUpperCase())}</span><span class="message-contact-copy"><strong>${esc(contact.name)}</strong><small>Начать переписку</small></span></button>`).join("")
      :'<p class="message-search-hint">Ученик не найден.</p>';
  }catch(error){
    if(results)results.innerHTML=`<p class="message-error" role="alert">Не удалось выполнить поиск: ${esc(error.message)}</p>`;
  }
}

async function refreshActiveMessage(scrollToBottom=false){
  const peerId=activeMessagePeer;
  if(!peerId||!$("#messageHistory"))return;
  const history=$("#messageHistory");
  const wasNearBottom=history.scrollHeight-history.scrollTop-history.clientHeight<60;
  try{
    const data=await api(`/api/messages?peer_id=${peerId}`);
    if(activeMessagePeer!==peerId||!$("#messageHistory"))return;
    $("#messageChatTitle").textContent=data.peer.name;
    history.innerHTML=data.messages.length?data.messages.map(message=>`<article class="message-bubble ${message.senderId===state.user.id?"mine":""}"><p>${esc(message.body)}</p><time>${esc(formatProfileDateTime(message.createdAt))}</time></article>`).join("")
      :'<p class="message-conversation-empty">Это начало вашей переписки. Напиши первое сообщение.</p>';
    if(scrollToBottom||wasNearBottom)history.scrollTop=history.scrollHeight;
  }catch(error){
    if(activeMessagePeer===peerId&&history)history.innerHTML=`<p class="message-error" role="alert">Не удалось загрузить сообщения: ${esc(error.message)}</p>`;
  }
}

async function openMessageThread(peerId,name){
  if(!state.user)return;
  activeMessagePeer=peerId;
  $("#messageChatTitle").textContent=name||"Переписка";
  $("#messageHistory").innerHTML='<p class="message-search-hint">Загружаем переписку…</p>';
  $("#messageForm").hidden=false;
  await refreshActiveMessage(true);
  refreshMessageThreads();
}

function renderMessages(){
  if(!state.user){
    activeMessagePeer=null;
    app.innerHTML=`<div class="page-title"><h1>Сообщения</h1><p>Личные переписки с другими пользователями C++Lab</p></div><section class="panel messages-login"><h2>Войди, чтобы общаться</h2><p>Переписываться могут только зарегистрированные пользователи.</p><button class="primary" type="button" id="messagesLogin">Войти в аккаунт</button></section>`;
    return;
  }
  app.innerHTML=`<div class="page-title"><h1>Сообщения</h1><p>Личные переписки с другими пользователями C++Lab</p></div>
    <section class="messages-layout">
      <aside class="panel messages-sidebar">
        <label class="message-search-label" for="messageContactSearch">Найти пользователя</label>
        <input id="messageContactSearch" class="search-field message-search-input" type="search" maxlength="50" autocomplete="off" placeholder="Начни вводить имя">
        <div id="messageSearchResults" class="message-search-results"><p class="message-search-hint">Введи имя пользователя, чтобы найти его.</p></div>
        <h2>Недавние диалоги</h2>
        <div id="messageThreads" class="message-thread-list"><p class="message-search-hint">Загружаем переписки…</p></div>
      </aside>
      <section class="panel messages-chat" aria-label="Переписка">
        <header class="messages-chat-header"><span class="message-contact-avatar">✉</span><strong id="messageChatTitle">Выбери собеседника</strong></header>
        <div id="messageHistory" class="message-history" aria-live="polite"><p class="message-conversation-empty">Найди ученика слева или открой недавний диалог.</p></div>
        <form id="messageForm" class="message-compose" hidden>
          <label class="visually-hidden" for="messageBody">Текст сообщения</label>
          <textarea id="messageBody" maxlength="1000" rows="2" placeholder="Напиши сообщение…" required></textarea>
          <button type="submit" class="primary">Отправить</button>
        </form>
      </section>
    </section>`;
  refreshMessageThreads();
  messageRefreshTimer=setInterval(()=>{
    refreshMessageThreads();
    refreshActiveMessage();
  },6000);
}

document.addEventListener("input",event=>{
  if(event.target.id!=="messageContactSearch")return;
  clearTimeout(messageSearchTimer);
  const query=event.target.value;
  messageSearchTimer=setTimeout(()=>searchMessageContacts(query),250);
});

document.addEventListener("click",event=>{
  const login=event.target.closest("#messagesLogin");
  if(login){openAuth("login");return;}
  const peer=event.target.closest("[data-open-message]");
  if(peer)openMessageThread(Number(peer.dataset.openMessage),peer.dataset.peerName);
});

document.addEventListener("submit",async event=>{
  if(event.target.id!=="messageForm")return;
  event.preventDefault();
  if(!activeMessagePeer)return;
  const form=event.target;
  const input=$("#messageBody");
  const button=form.querySelector("button[type=submit]");
  const text=input.value.trim();
  if(!text)return;
  button.disabled=true;
  try{
    await api("/api/messages",{method:"POST",body:JSON.stringify({recipientId:activeMessagePeer,body:text})});
    input.value="";
    await refreshActiveMessage(true);
    await refreshMessageThreads();
  }catch(error){
    toast(`Не удалось отправить сообщение: ${error.message}`);
  }finally{
    button.disabled=false;
  }
});

function getSiteAiContext(){
  const context={section:$("#breadcrumbs")?.textContent||state.route};
  if(state.route==="course"){
    const id=Number(location.hash.slice(1).split("/")[1]);
    const course=state.courses.find(item=>item.id===id);
    if(course){
      context.course={title:course.title,description:course.description,lessons:course.lessonTitles||[]};
      if(state.activeLesson?.courseId===course.id){
        context.currentLesson=course.lessonTitles?.[state.activeLesson.lessonId-1];
        const material=getLessonMaterial(course.id,state.activeLesson.lessonId);
        if(material)context.currentExercise=material.exercise;
      }
    }
  }else if(state.route==="courses"||state.route==="my-courses"){
    context.courses=state.courses.map(({title,description,lessonTitles})=>({title,description,lessons:lessonTitles||[]}));
  }
  return JSON.stringify(context).slice(0,4_000);
}

function updateSiteAiContext(){
  const note=$("#siteAiContext");
  if(!note) return;
  const section=$("#breadcrumbs")?.textContent||"текущем разделе";
  note.textContent=`Открыт раздел «${section}». Краткий контекст курса или задания передаётся вместе с вопросом.`;
}

function renderHome(){
  app.innerHTML=`
    <section class="hero">
      <div class="hero-copy">
        <div class="eyebrow">Интерактивная платформа C++</div>
        <h1>Освой C++ от первых строк кода до <span>реальных проектов</span></h1>
        <p>Изучай язык пошагово, решай практические задачи и превращай теорию в рабочие программы.</p>
        <div class="hero-actions">
          <button class="primary" data-go="courses">Начать обучение</button>
          <button class="secondary" data-go="courses">Посмотреть курсы</button>
        </div>
      </div>
      <div class="hero-art">
        <img src="/assets/illustrations/home-coding.svg" alt="Ноутбук с программой C++ рядом с учебными карточками">
      </div>
    </section>
    <section class="certificate-promo" aria-labelledby="certificatePromoTitle">
      <div class="certificate-promo-mark" aria-hidden="true">◇</div>
      <div class="certificate-promo-copy"><span class="eyebrow">ТВОЙ РЕЗУЛЬТАТ</span><h2 id="certificatePromoTitle">Заверши курс — получи сертификат</h2><p>Пройди все уроки курса и забери именной сертификат C++Lab. Его можно открыть и сохранить в PDF.</p><small>Учебный сертификат платформы, не документ государственного образца.</small></div>
      <button class="primary" data-go="achievements">Как получить сертификат</button>
    </section>
    <div class="section-head"><div><h2>Учись эффективно</h2><p>Всё необходимое для уверенного освоения C++</p></div></div>
    <div class="feature-grid">
      <article class="feature-card"><div class="feature-icon">⌘</div><h3>Практика с первого урока</h3><p>В каждом уроке есть отдельное задание, подсказка и редактор C++.</p></article>
      <article class="feature-card"><div class="feature-icon">⌘</div><h3>Запуск прямо в теме</h3><p>Пиши программу и проверяй её вывод, не покидая материал урока.</p></article>
      <article class="feature-card"><div class="feature-icon">◇</div><h3>Прогресс и достижения</h3><p>Следи за результатами и получай награды за освоенные навыки.</p></article>
    </div>
    <div class="section-head"><div><h2>Популярные курсы</h2><p>10 последовательных курсов от основы до итогового проекта</p></div><button class="text-button" data-go="courses">Все курсы →</button></div>
    <div class="course-grid">${state.courses.slice(0,6).map(course=>courseCard(course)).join("")}</div>
    <div class="practice-band">
      <div><h2>Практика встроена в каждый урок</h2><p>Выбери тему курса, изучи объяснение и сразу закрепи её собственным решением с подсказкой и запуском кода.</p></div>
      <div class="practice-stats"><button class="primary" data-go="courses">Выбрать курс</button></div>
    </div>
    <section class="reviews-section" aria-labelledby="studentReviewsTitle">
      <div class="section-head"><div><h2 id="studentReviewsTitle">Отзывы учеников</h2><p>Расскажите, что вам нравится и что можно улучшить</p></div><span class="reviews-badge">Ваше мнение важно</span></div>
      <div id="reviewsContent" aria-live="polite"><div class="panel reviews-loading">Загружаем отзывы…</div></div>
    </section>
    <footer class="home-contact" aria-labelledby="companyContactsTitle">
      <div class="home-contact-heading">
        <span class="eyebrow">СВЯЖИТЕСЬ С НАМИ</span>
        <h2 id="companyContactsTitle">Контакты C++Lab</h2>
        <p>Учебная платформа для тех, кто хочет освоить C++.</p>
      </div>
      <div class="home-contact-details">
        <div class="home-contact-item"><span>Адрес</span><strong>Казахстан, г. Алматы, ул. Псевдокода, 404, офис 7</strong></div>
        <div class="home-contact-item"><span>Электронная почта</span><a href="mailto:hello@cpplab.example">hello@cpplab.example</a></div>
      </div>
      <p class="home-contact-disclaimer">Демонстрационные контакты: адрес вымышленный, а домен .example зарезервирован для примеров. Это не реальные реквизиты компании.</p>
    </footer>`;
  loadReviews();
}

function reviewStars(rating){
  return `<span class="review-stars-display" aria-label="Оценка: ${rating} из 5">${[1,2,3,4,5].map(star=>`<span class="${star<=rating?"is-filled":""}" aria-hidden="true">★</span>`).join("")}</span>`;
}

function reviewPanel(data){
  const count=Number(data.count)||0;
  const average=count?Number(data.average).toFixed(1):"—";
  const reviews=data.reviews||[];
  const plural=new Intl.PluralRules("ru").select(count);
  const reviewWord={one:"отзыв",few:"отзыва",many:"отзывов",other:"отзыва"}[plural];
  return `<div class="reviews-summary panel">
      <div class="reviews-score"><strong>${esc(average)}</strong>${count?reviewStars(Math.round(Number(data.average))):""}<span>${count?`${count} ${reviewWord}`:"Пока нет отзывов — оставьте первый"}</span></div>
      <div class="reviews-invite"><button class="primary" type="button" data-review-toggle>${data.myReview?"Изменить свой отзыв":"Оставить отзыв"}</button><p>Нужен аккаунт. Имя не показывается без вашего согласия; отзыв будет виден всем посетителям.</p></div>
    </div>
    <div id="reviewFormContainer" class="review-form-container" hidden></div>
    <div class="reviews-list">${reviews.length?reviews.map(review=>`<article class="review-card panel">
      <div class="review-card-head"><strong>${esc(review.author)}</strong>${reviewStars(Number(review.rating))}<time datetime="${esc(review.createdAt)}">${esc(new Date(review.createdAt).toLocaleDateString("ru-RU"))}</time></div>
      <p>${esc(review.body)}</p>
    </article>`).join(""):'<div class="reviews-empty panel"><span class="reviews-quote" aria-hidden="true">“</span><div><h3>Будьте первым, кто поделится впечатлением</h3><p>Оцените платформу и расскажите, что помогло в обучении или что стоит сделать лучше.</p></div></div>'}</div>`;
}

async function loadReviews(){
  const container=$("#reviewsContent");
  if(!container)return;
  try{
    const data=await api("/api/reviews");
    state.reviews=data;
    if(container.isConnected)container.innerHTML=reviewPanel(data);
  }catch(error){
    if(container.isConnected)container.innerHTML=`<div class="panel reviews-load-error">Не удалось загрузить отзывы: ${esc(error.message)} <button class="secondary" type="button" data-review-retry>Повторить</button></div>`;
  }
}

function reviewForm(review){
  const selected=Number(review?.rating)||0;
  return `<form class="review-form panel" id="reviewForm">
    <div class="review-form-heading"><div><h3>${review?"Обновить отзыв":"Поделитесь впечатлением"}</h3><p>Оцените сайт и напишите не менее 5 символов.</p></div><button class="review-cancel" type="button" data-review-cancel aria-label="Закрыть форму">×</button></div>
    <fieldset class="review-rating-field"><legend>Ваша оценка <span aria-hidden="true">*</span></legend>
      <div class="review-rating" role="radiogroup" aria-label="Оценка сайта">${[1,2,3,4,5].map(star=>`<button type="button" class="review-star ${star<=selected?"selected":""}" role="radio" aria-label="${star} из 5 звёзд" aria-checked="${star===selected}" data-review-rating="${star}">★</button>`).join("")}<span id="reviewRatingLabel" class="review-rating-label">${selected?`${selected} из 5`:"Выберите оценку"}</span></div>
      <input type="hidden" id="reviewRating" value="${selected}">
    </fieldset>
    <label class="review-text-label" for="reviewText">Ваш отзыв</label>
    <textarea id="reviewText" minlength="5" maxlength="500" required placeholder="Что оказалось полезным? Чего не хватает?" rows="4">${esc(review?.body||"")}</textarea>
    <div class="review-form-footer"><label class="review-name-option"><input id="reviewShowName" type="checkbox" ${review?.showName?"checked":""}> Показывать моё имя</label><span id="reviewCharCount">${review?.body?.length||0}/500</span></div>
    <p class="review-privacy-note">Не указывайте личные данные. Отзыв сразу появится на сайте; его можно будет изменить.</p>
    <p class="review-form-status" id="reviewFormStatus" role="status" aria-live="polite"></p>
    <button class="primary review-submit" type="submit">${review?"Сохранить изменения":"Опубликовать отзыв"}</button>
  </form>`;
}

function courseCard(c,showCompletedAnalysis=false){
  return `<article class="course-card" data-course="${c.id}">
    <div class="course-card-art"><img src="${courseIllustration(c.id)}" alt="" loading="lazy"></div>
    <div class="course-card-top"><span class="course-number">${String(c.id).padStart(2,"0")}</span><span class="status ${c.status==="completed"?"completed":c.status==="in-progress"?"progress":""}">${statusLabel(c.status)}</span></div>
    <h3>${esc(c.title)}</h3><p>${esc(c.description)}</p>
    <div class="course-meta"><span>${esc(c.level)}</span><span>·</span><span>${c.lessons} уроков</span><span>·</span><span>${esc(c.duration)}</span></div>
    <div class="course-progress"><div class="progress-track"><div style="width:${c.percent}%"></div></div><strong>${c.percent}%</strong></div>
    ${showCompletedAnalysis&&c.percent===100?`<div class="my-course-analysis"><button type="button" class="secondary" data-course-analysis="${c.id}">ИИ-анализ: что прокачать</button><div class="analysis-result" id="courseAnalysis-${c.id}" aria-live="polite">Получите рекомендации по темам этого завершённого курса.</div></div>`:""}
  </article>`;
}

function courseIllustration(courseId){
  const id=Number(courseId);
  const name=Number.isInteger(id)&&id>=1&&id<=10?String(id).padStart(2,"0"):"general";
  return `/assets/illustrations/course-${name}.svg`;
}

function lessonPreviewCode(source=""){
  const lines=String(source).split("\n").map(line=>line.trim())
    .filter(line=>line&&!line.startsWith("#include")&&!line.startsWith("//"));
  const snippet=lines.slice(0,2).join("\n");
  return snippet.length>84?snippet.slice(0,81)+"...":snippet||'std::cout << "C++";';
}

function renderCourses(my=false){
  app.innerHTML=`<div class="page-title"><h1>${my?"Мои курсы":"Каталог курсов"}</h1><p>${my?"Продолжи обучение; на карточках завершённых курсов доступны ИИ-рекомендации":"Последовательная программа изучения C++ с нуля до проектов"}</p></div>
    <div class="toolbar"><input class="search-field" id="courseSearch" placeholder="Поиск курса..."><select id="levelFilter"><option value="">Все уровни</option><option>Начальный</option><option>Средний</option><option>Продвинутый</option></select></div>
    <div class="filters"><button class="filter active" data-filter="all">Все курсы</button><button class="filter" data-filter="in-progress">В процессе</button><button class="filter" data-filter="completed">Завершённые</button><button class="filter" data-filter="not-started">Не начаты</button></div>
    <div class="course-grid" id="courseGrid">${(my?state.courses.filter(c=>c.status!=="not-started"):state.courses).map(course=>courseCard(course,my)).join("")}</div>`;
  $("#courseSearch").addEventListener("input",filterCourses);
  $("#levelFilter").addEventListener("change",filterCourses);
}

function filterCourses(){
  const q=$("#courseSearch").value.toLowerCase();
  const level=$("#levelFilter").value;
  const active=$(".filter.active")?.dataset.filter||"all";
  let list=state.courses.filter(c=>(state.route!=="my-courses"||c.status!=="not-started")&&(!q||c.title.toLowerCase().includes(q))&&(!level||c.level===level)&&(active==="all"||c.status===active));
  $("#courseGrid").innerHTML=list.map(course=>courseCard(course,state.route==="my-courses")).join("")||'<div class="panel">Курсы не найдены</div>';
}

const INTRO_LESSONS = [
  {
    theory:"C++ — компилируемый язык: программист пишет исходный текст, компилятор проверяет его и создаёт программу, которую можно запустить. Поэтому ошибка в синтаксисе обычно обнаруживается до запуска. Почти каждая консольная программа начинает работу с функции main.",
    code:`#include <iostream>

int main() {
    std::cout << "Привет, C++!" << '\\n';
    return 0;
}`,
    breakdown:["#include <iostream> подключает средства ввода и вывода.","int main() — точка входа: выполнение начинается здесь.","std::cout выводит текст, а '\\n' переводит курсор на новую строку.","return 0 сообщает операционной системе об успешном завершении."],
    exercise:"Измените сообщение на своё приветствие и выведите его двумя строками: имя программы и короткую фразу о том, чему она учится.",
    quiz:{question:"Что делает компилятор?",options:["Переводит исходный код в исполняемую программу","Хранит файлы проекта","Автоматически придумывает алгоритм"],correct:0,explanation:"Компилятор проверяет исходный текст и создаёт исполняемый файл."}
  },
  {
    theory:"Редактор кода помогает писать и читать текст программы, а компилятор превращает этот текст в исполняемый файл. IDE объединяет редактор, компилятор и средства запуска в одной программе. Для начала достаточно установить один набор инструментов и проверить его короткой программой.",
    code:`// macOS: установить инструменты Apple
xcode-select --install

// Проверить компилятор
clang++ --version

// Собрать файл и запустить программу
clang++ main.cpp -std=c++17 -o app
./app`,
    breakdown:["main.cpp — исходный файл с программой.","clang++ — компилятор C++ в macOS; на Windows часто используют MSVC или MinGW-w64.","-std=c++17 выбирает стандарт языка, а -o app задаёт имя результата.","IDE не заменяет понимание компиляции: она просто запускает эти шаги за вас."],
    exercise:"Создайте файл main.cpp, соберите его выбранным способом и запишите, какую команду или кнопку IDE вы использовали. Если появится ошибка, сохраните её полный текст.",
    quiz:{question:"Чем компилятор отличается от редактора?",options:["Редактор запускает программу, а компилятор форматирует текст","Компилятор создаёт исполняемую программу из исходного кода","Это два названия одной и той же функции"],correct:1,explanation:"Редактор предназначен для написания текста, компилятор — для его проверки и сборки."}
  },
  {
    theory:"Структура программы задаёт порядок её выполнения. Директивы #include подключают объявления библиотек, функция main содержит команды программы, фигурные скобки обозначают её тело, а точка с запятой завершает большинство инструкций. Можно писать std:: перед именем библиотечного объекта, чтобы явно указать пространство имён.",
    code:`#include <iostream>

int main() {
    std::cout << "Первая команда" << '\\n';
    std::cout << "Вторая команда" << '\\n';
    return 0;
}`,
    breakdown:["Строки #include начинаются с решётки и не завершаются точкой с запятой.","Фигурные скобки { } ограничивают команды функции main.","Оператор std::cout выполняет вывод; точка с запятой завершает оператор.","Команды внутри main выполняются по порядку, сверху вниз."],
    exercise:"Добавьте в программу три команды вывода. Предскажите порядок строк до запуска, затем сравните результат.",
    quiz:{question:"Зачем нужны фигурные скобки после main()?",options:["Они отмечают начало и конец тела функции","Они подключают библиотеку","Они завершают каждую инструкцию"],correct:0,explanation:"Скобки ограничивают блок команд, принадлежащих функции."}
  },
  {
    theory:"Для вывода используется std::cout и оператор <<, для чтения — std::cin и оператор >>. Потоковый ввод разделяет данные по пробелам: например, два значения можно прочитать последовательно. Для текста с пробелами позже понадобится std::getline. Переменную нужно объявить до того, как в неё читают данные.",
    code:`#include <iostream>
#include <string>

int main() {
    std::string name;
    int age;
    std::cin >> name >> age;
    std::cout << "Привет, " << name
              << "! Через год тебе будет " << age + 1 << '\\n';
    return 0;
}`,
    breakdown:["std::string name; создаёт переменную для текста.","int age; создаёт переменную для целого числа.","std::cin >> name >> age; читает два значения, разделённых пробелом.","Оператор << соединяет выводимые фрагменты; age + 1 вычисляется перед выводом."],
    exercise:"Напишите программу, которая читает два целых числа и выводит их сумму. Проверьте её на входных данных 7 5: ожидаемый результат — 12.",
    quiz:{question:"Какой оператор используется с std::cin для чтения?",options:["<<","==",">>"],correct:2,explanation:"Оператор >> извлекает очередное значение из потока ввода."}
  },
  {
    theory:"Компиляция, запуск и проверка результата — разные этапы. Синтаксическая ошибка мешает собрать программу; ошибка выполнения появляется уже во время работы; логическая ошибка означает, что программа запускается, но считает или выводит не то. Читай первую диагностику компилятора, сверяй номер строки и проверяй небольшие изменения по одному.",
    code:`#include <iostream>

int main() {
    int number;
    std::cin >> number;
    int doubled = number * 2;
    std::cout << "Удвоенное число: " << doubled << '\\n';
    return 0;
}`,
    breakdown:["Сначала проверьте, что файл сохранён с расширением .cpp.","Соберите программу и исправляйте первую ошибку компилятора — следующие иногда вызваны ею.","Если программа запускается, но ответ неверный, проверьте формулу и входные данные.","Для этого примера ввод 6 должен дать 12; это проверка поведения, а не только успешной сборки."],
    exercise:"Вставьте в одну из строк примера намеренную синтаксическую ошибку, например пропустите точку с запятой. Соберите программу, найдите сообщение компилятора и восстановите строку.",
    quiz:{question:"Программа собирается и запускается, но удваивает число неверно. Какой это тип ошибки?",options:["Ошибка логики","Ошибка установки редактора","Синтаксическая ошибка"],correct:0,explanation:"Если программа запускается, но вычисляет неправильный результат, нужно искать логическую ошибку."}
  }
];

const INTRO_EXTENSIONS = [
  {
    theory:"Исходный код проходит несколько отдельных этапов: препроцессор обрабатывает директивы, компилятор переводит исходник, а компоновщик соединяет необходимые части программы. Понимание этапов помогает отличить ошибку в коде от отсутствующего инструмента или неправильной команды сборки.",
    code:`// Небольшой исходный файл\n#include <iostream>\nint main() { std::cout << \"Готово\\n\"; }`,
    edge:"проверка компиляции отдельно от запуска"
  },
  {
    theory:"Среда разработки состоит из редактора, компилятора и способа запускать программу. Эти компоненты могут быть объединены в IDE или настроены отдельно. После установки проверьте версию компилятора и соберите минимальный файл: так вы заранее узнаете, работает ли весь путь от сохранения исходника до запуска.",
    code:`// Пример команд для clang++\nclang++ --version\nclang++ main.cpp -std=c++17 -Wall -o app\n./app`,
    edge:"запуск команды из папки, где лежит main.cpp"
  },
  {
    theory:"Программа начинается с main, а команды внутри функции выполняются последовательно. Заголовки объявляют готовые средства стандартной библиотеки; подключайте только то, что используете. Каждая инструкция должна быть корректно завершена, а блоки — ограничены парными фигурными скобками.",
    code:`#include <iostream>\nint main() {\n    std::cout << \"Шаг 1\\n\";\n    std::cout << \"Шаг 2\\n\";\n    return 0;\n}`,
    edge:"пропущенная точка с запятой и непарная скобка"
  },
  {
    theory:"Стандартный ввод и вывод — потоки, поэтому можно соединять несколько операций в одну цепочку. Числа читаются в переменные подходящего типа; для строк с пробелами используйте getline. Сначала убедитесь, что данные прочитаны, и только потом применяйте их в вычислениях.",
    code:`int first, second;\nif (std::cin >> first >> second) {\n    std::cout << first + second << '\\n';\n}`,
    edge:"ввод двух значений в разном порядке или неверного типа"
  },
  {
    theory:"Ошибки удобно искать по этапам: сначала проверить сборку, затем запуск и только после этого правильность результата. Компилятор часто сообщает строку и тип проблемы, но может указать на место, где ошибка стала заметна, а не где она возникла. После изменения одной строки повторите тест на известном примере.",
    code:`// Для входа 6 ожидается результат 12\nint number;\nstd::cin >> number;\nstd::cout << number * 2 << '\\n';`,
    edge:"логическая ошибка при успешной компиляции и запуске"
  }
];

const COURSE_GUIDES = {
  2:{theory:"Переменная — именованное место для значения. Тип определяет, какие данные хранятся и какие операции над ними допустимы. Выбирай тип по смыслу: int для обычных целых чисел, long long для больших целых, double для дробных значений, bool для «да/нет», std::string для текста. Неинициализированную переменную нельзя безопасно использовать.",code:`#include <iostream>\n#include <string>\n\nint main() {\n    std::string name = \"Аня\";\n    int lessons = 5;\n    double average = 4.5;\n    bool passed = true;\n    std::cout << name << \": \" << lessons << \", \" << average << \", \" << passed << '\\n';\n}`,breakdown:["Тип пишется перед именем переменной.","Оператор = присваивает начальное значение.","Кавычки нужны для строк и символов; числа записываются без кавычек.","Выбирайте тип, который подходит диапазону и смыслу данных."],exercise:"Объявите переменные для названия курса, числа уроков и процента прохождения. Подберите для каждой подходящий тип и выведите значения.",quiz:{question:"Какой тип подходит для значения «пройдено / не пройдено»?",options:["bool","std::string","double"],correct:0,explanation:"Для логического значения true/false предназначен bool."}},
  3:{theory:"Операторы преобразуют значения в новые результаты. Арифметические операторы +, -, * и / выполняют вычисления, % даёт остаток от деления целых чисел, а сравнения возвращают bool. У целых чисел деление отбрасывает дробную часть. Скобки помогают явно задать порядок вычислений.",code:`int a = 17;\nint b = 5;\nint quotient = a / b;\nint remainder = a % b;\nstd::cout << quotient << ' ' << remainder << '\\n';`,breakdown:["17 / 5 для int равно 3, а не 3.4.","17 % 5 равно 2 — это остаток после деления.","Сравнение a > b возвращает true или false.","Скобки (a + b) * 2 делают порядок вычисления очевидным."],exercise:"Вычислите для двух целых чисел сумму, произведение и остаток от деления. Продумайте отдельно случай деления на ноль.",quiz:{question:"Чему равно 17 % 5?",options:["3","2","0"],correct:1,explanation:"5 помещается в 17 три раза, остаток равен 2."}},
  4:{theory:"Условие позволяет программе выбрать ветку действий. В if указывается выражение типа bool; else выполняется, если условие ложно. Несколько вариантов можно связать через else if. Для нескольких фиксированных значений подходит switch. Важно проверять границы диапазонов и не путать присваивание = со сравнением ==.",code:`int score = 74;\nif (score >= 90) {\n    std::cout << \"Отлично\";\n} else if (score >= 60) {\n    std::cout << \"Зачёт\";\n} else {\n    std::cout << \"Нужно повторить\";\n}`,breakdown:["Условие в круглых скобках вычисляется первым.","Операторы сравнения вроде >= дают логический результат.","В цепочке else if проверка идёт сверху вниз; срабатывает первая подходящая ветка.","Фигурные скобки группируют команды каждой ветки."],exercise:"Составьте классификацию температуры: ниже 0 — мороз, от 0 до 20 — прохладно, выше 20 — тепло. Проверьте ровно 0 и 20.",quiz:{question:"Что означает оператор == в условии?",options:["Присвоить значение","Проверить равенство","Увеличить на единицу"],correct:1,explanation:"== сравнивает значения; одиночный = выполняет присваивание."}},
  5:{theory:"Цикл повторяет блок команд. for удобен, когда известно число повторений: в нём обычно задают счётчик, условие продолжения и шаг. while проверяет условие перед каждой итерацией, а do-while выполняет тело хотя бы один раз. Следи, чтобы на каждом шаге условие могло стать ложным.",code:`for (int i = 1; i <= 5; ++i) {\n    std::cout << i << ' ';\n}`,breakdown:["int i = 1 задаёт начальное значение счётчика.","i <= 5 проверяется перед каждой итерацией.","++i увеличивает i на единицу.","При i == 6 условие ложно, поэтому цикл заканчивается."],exercise:"Выведите числа от 1 до N и отдельно посчитайте их сумму. Проверьте случай N=1 и убедитесь, что цикл не зацикливается.",quiz:{question:"Когда выполняется условие цикла while?",options:["Перед каждой итерацией","Только после завершения","Только один раз при компиляции"],correct:0,explanation:"while проверяет условие перед каждой итерацией."}},
  6:{theory:"Массив хранит несколько значений одного типа, а индекс элемента начинается с нуля. Для коллекций переменного размера в современном C++ обычно используют std::vector; для текста — std::string. Выход за допустимые границы индекса может привести к неопределённому поведению, поэтому следи за размером контейнера.",code:`#include <iostream>\n#include <vector>\n\nint main() {\n    std::vector<int> scores{4, 5, 3};\n    int total = 0;\n    for (int score : scores) total += score;\n    std::cout << total << '\\n';\n}`,breakdown:["std::vector<int> хранит последовательность целых чисел.","Вектор scores содержит три элемента; первый имеет индекс 0.","Цикл for по диапазону по очереди получает каждый элемент.","total накапливает сумму, начиная с нуля."],exercise:"Создайте вектор оценок, найдите в цикле максимальное значение и обработайте пустой список отдельно.",quiz:{question:"С какого индекса начинается обычный массив C++?",options:["0","1","-1"],correct:0,explanation:"Первый элемент массива имеет индекс 0."}},
  7:{theory:"Функция объединяет команды, выполняющие одну понятную задачу. Её объявление задаёт тип результата, имя и параметры. Параметры передают функции данные, а return возвращает значение вызывающему коду. Разделение программы на небольшие функции облегчает чтение и проверку.",code:`int square(int number) {\n    return number * number;\n}\n\nint main() {\n    int result = square(4);\n    std::cout << result << '\\n';\n}`,breakdown:["int перед именем square означает, что функция возвращает целое число.","number — параметр, в который при вызове попадёт аргумент 4.","return завершает функцию и передаёт результат назад.","В main результат сохраняется в result и затем выводится."],exercise:"Напишите функцию, принимающую два целых числа и возвращающую большее. Продумайте, что происходит при равных аргументах.",quiz:{question:"Что делает return в функции?",options:["Возвращает значение и завершает выполнение функции","Начинает цикл","Создаёт новый параметр"],correct:0,explanation:"return передаёт результат вызывающему коду и завершает текущий вызов."}},
  8:{theory:"Ссылка — другое имя уже существующей переменной. Указатель хранит адрес объекта и может быть пустым (nullptr). Оператор & получает адрес, а * обращается к объекту по адресу. Перед разыменованием нужно убедиться, что указатель указывает на действительный объект; не используй адрес локальной переменной после выхода из её области видимости.",code:`int value = 42;\nint& alias = value;\nint* pointer = &value;\nalias = 50;\nif (pointer != nullptr) {\n    std::cout << *pointer << '\\n';\n}`,breakdown:["int& alias — ссылка на существующую переменную value.","&value берёт адрес value.","pointer хранит этот адрес; nullptr означает отсутствие объекта.","*pointer читает значение по адресу; здесь результат 50 после изменения через alias."],exercise:"Создайте функцию, которая получает число по ссылке и меняет его. Затем сравните это с передачей числа по значению.",quiz:{question:"Что хранит указатель?",options:["Адрес объекта","Только текстовое имя объекта","Автоматическую копию программы"],correct:0,explanation:"Указатель содержит адрес памяти объекта или nullptr."}},
  9:{theory:"Структура объединяет связанные данные, а класс может объединить данные и операции над ними. Объект — конкретный экземпляр такого типа. Инкапсуляция ограничивает прямой доступ к внутренним данным и задаёт понятный интерфейс через методы. Сначала моделируй сущности, их состояние и действия, затем связывай объекты.",code:`#include <string>\n\nstruct Student {\n    std::string name;\n    int grade;\n};\n\nint main() {\n    Student student{\"Алия\", 5};\n    std::cout << student.name << \": \" << student.grade;\n}`,breakdown:["struct объявляет новый тип Student.","Поля name и grade описывают данные одного ученика.","student — объект типа Student с собственными значениями полей.","Оператор . обращается к полю объекта."],exercise:"Спроектируйте тип Book с автором и названием. Создайте два объекта и выведите данные каждого.",quiz:{question:"Что такое объект класса или структуры?",options:["Экземпляр типа со своими значениями полей","Файл компилятора","Обязательный заголовочный файл"],correct:0,explanation:"Объект — конкретная переменная, созданная на основе пользовательского типа."}},
  10:{theory:"Потоки из <fstream> позволяют читать данные из файлов и записывать результаты. Открытие файла может завершиться неудачей, поэтому проверяй состояние потока до работы с ним. Закрытие обычно происходит автоматически при уничтожении объекта потока, но данные нужно записывать в понятном формате и обрабатывать отсутствие файла.",code:`#include <fstream>\n#include <iostream>\n\nint main() {\n    std::ofstream output(\"result.txt\");\n    if (!output) {\n        std::cerr << \"Не удалось открыть файл\\n\";\n        return 1;\n    }\n    output << \"Результат: 42\\n\";\n}`,breakdown:["<fstream> объявляет файловые потоки.","std::ofstream открывает файл для записи.","Проверка if (!output) обнаруживает ошибку открытия.","Оператор << записывает текст в поток файла."],exercise:"Запишите в файл название проекта и число выполненных уроков. Затем проверьте, что файл создался, а повторный запуск не приводит к неожиданному результату.",quiz:{question:"Для чего используется std::ofstream?",options:["Для записи в файл","Для чтения с клавиатуры","Для объявления класса"],correct:0,explanation:"ofstream — поток вывода, который записывает данные в файл."}}
};

const COURSE_THEORY_READINGS = {
  1:[
    {title:"От задачи до работающей программы",paragraphs:[
      "Программа начинается не с команды cout, а с точного понимания задачи. Сформулируйте, какие данные поступают на вход, какой результат требуется и какие ограничения заданы. Например, для расчёта среднего важно знать, сколько оценок будет введено и что делать, если список пуст. Такая формулировка помогает выбрать типы данных и заранее увидеть особые случаи.",
      "Затем решение превращают в последовательность шагов: прочитать значения, выполнить вычисление, показать результат. Компьютер выполняет именно записанные команды и не догадывается о намерениях автора. Поэтому каждому шагу соответствует выражение или оператор C++, а промежуточные значения полезно хранить в переменных с понятными именами. Перед запуском можно вручную пройти алгоритм на маленьком примере."
    ]},
    {title:"Как исходный текст становится программой",paragraphs:[
      "Файл с расширением cpp содержит исходный текст. Перед запуском компилятор разбирает его, проверяет правила языка, переводит код в машинные инструкции и передаёт результат компоновщику, который соединяет нужные части программы. Ошибка на каждом этапе означает разное: неверный синтаксис исправляют в коде, а отсутствующий компилятор или библиотеку — в настройке среды.",
      "IDE объединяет редактор, сборку и запуск в одном интерфейсе, но не отменяет эти этапы. Команда сборки обычно сообщает стандарт языка и имя выходного файла. Флаги предупреждений помогают заметить сомнительные места заранее. Если сборка прошла успешно, это доказывает лишь, что код удалось перевести; правильность вычислений надо проверить отдельными тестами."
    ]},
    {title:"Структура файла, функция main и библиотека",paragraphs:[
      "Директива include подключает объявления готовых средств, например потоков ввода и вывода. Она не вставляет в программу произвольные действия, а сообщает компилятору, какие имена и типы доступны. Пространство имён std группирует стандартные компоненты языка; запись std::cout явно показывает, откуда взялось это имя, и уменьшает риск случайного совпадения с собственными именами.",
      "Выполнение консольной программы начинается с main. Фигурные скобки задают тело функции, а команды внутри обычно выполняются сверху вниз. Большинство операторов заканчивается точкой с запятой; пропущенный знак часто вызывает сообщение компилятора на следующей строке, где он заметил последствие ошибки. Отступы не меняют смысл программы, но помогают человеку видеть вложенность блоков."
    ]},
    {title:"Типы данных и потоки ввода-вывода",paragraphs:[
      "Числа, символы, текст и логические значения хранятся по-разному. Тип int подходит для многих целых значений, double — для приближённых дробных вычислений, bool — для истинности условия, а std::string — для текста. Тип определяет допустимые операции и диапазон значений. Выбирайте его по смыслу задачи, а не только по тому, какой вариант проще написать.",
      "std::cin читает значения в переменные, а std::cout формирует вывод из нескольких частей. Оператор >> разделяет ввод по пробельным символам, поэтому для строки с пробелами нужен getline. Перед вычислением проверьте, что ввод состоялся и данные имеют ожидаемый вид. Выводите подписи только тогда, когда формат задачи это допускает: автоматическая проверка часто сравнивает результат посимвольно."
    ]},
    {title:"Ошибки, отладка и проверка результата",paragraphs:[
      "Синтаксическая ошибка мешает компиляции; ошибка выполнения появляется при работе программы; логическая ошибка приводит к неверному ответу, хотя программа собирается. Читайте диагностику с начала: первая ошибка часто вызывает остальные. Проверьте указанную строку, соседние скобки, имена и типы, внесите одно изменение и повторите сборку, чтобы понимать, какой шаг помог.",
      "Проверяйте программу на известном примере, затем на минимальном и граничном вводе. Для суммы это может быть ноль элементов, одно число и значения разного знака. Запишите ожидаемый результат до запуска: это превращает проверку в конкретное сравнение, а не догадку. Если ответ неверен, выведите или проследите промежуточные значения и найдите первый шаг, где фактическое состояние отличается от ожидаемого."
    ]}
  ],
  2:[
    {title:"Значение, переменная и тип",paragraphs:[
      "Переменная — это имя, через которое программа обращается к хранимому значению. Объявление сообщает компилятору тип и имя, а инициализация задаёт определённое начальное состояние. Имена вроде lessonCount и temperature поясняют смысл данных; короткие названия оправданы только в очень маленьких формулах. Объявляйте переменную как можно ближе к месту использования и не оставляйте её без необходимости изменяемой.",
      "Тип задаёт множество представимых значений и набор допустимых операций. Целое число удобно для счётчиков, дробный тип — для измерений, bool — для логических ответов, а строка — для текста. Один тип не становится точнее от того, что записать в него больше цифр. Продумайте диапазон заранее: счётчик учеников, сумма денег и средняя оценка могут требовать разных представлений."
    ]},
    {title:"Целые числа, дроби и точность",paragraphs:[
      "Целочисленные типы подходят для количества и индексов, но их диапазон конечен. Если умножить два больших значения, промежуточный результат тоже должен помещаться в выбранный тип. Для длинных целых часто используют long long; суффикс литерала помогает задать нужную разновидность числа. Не полагайтесь на случайное поведение при выходе за диапазон.",
      "double хранит приближённое двоичное представление дроби, поэтому некоторые десятичные значения нельзя представить точно. Из-за этого сравнение дробных результатов на полное равенство бывает ненадёжным; во многих задачах проверяют, меньше ли разница заданного допуска. Для денежных сумм часто выбирают целое число минимальных единиц, чтобы избежать неожиданных дробных остатков."
    ]},
    {title:"Константы, auto и преобразования",paragraphs:[
      "Если значение не должно меняться после инициализации, объявите его const. Это фиксирует намерение и позволяет компилятору поймать случайное присваивание. Константы полезны для коэффициентов, пределов и настроек, которые повторяются в нескольких местах. Когда смысл значения важен, дайте константе объясняющее имя вместо того, чтобы многократно вставлять загадочное число.",
      "auto просит компилятор вывести тип из начального выражения; это удобно для сложных типов, но не должно скрывать смысл простой переменной. Неявные преобразования иногда теряют дробную часть или меняют знак. static_cast показывает намерение преобразовать тип, однако не делает недопустимое значение безопасным. Преобразуйте до операции, если хотите изменить правила самой операции, например выполнить дробное деление."
    ]},
    {title:"Ввод, вывод и проверка данных",paragraphs:[
      "Потоковый ввод извлекает значения в порядке чтения. Если программа ожидает целое число, а пользователь ввёл слово, операция чтения может завершиться неудачей и оставить поток в ошибочном состоянии. В учебной задаче достаточно проверить результат выражения чтения; в более крупной программе ошибка должна привести к ясному сообщению или повторному запросу, а не к использованию неопределённых данных.",
      "Формат вывода тоже часть интерфейса. Число и строка могут склеиться без разделителя, а лишняя фраза способна нарушить ожидаемый формат. Выводите перевод строки там, где он нужен, и проверяйте пробелы. Для ввода текста с пробелами используйте getline; если до неё применялся оператор >>, учтите оставшийся символ перевода строки."
    ]},
    {title:"Модель переменных на примере прогресса",paragraphs:[
      "Для процента завершения нужны как минимум два значения: количество выполненных уроков и общее количество. Результат должен быть дробным, если возможны доли процента. Прежде чем делить, проверьте, что общее количество не равно нулю; иначе формула не определена. Этот пример показывает, почему типы, границы и смысл данных нужно проектировать совместно.",
      "Разделяйте исходные данные и вычисляемый результат: completedLessons описывает факт, а completionPercent — производное значение. Если можно, не храните одну и ту же информацию в двух местах: она способна разойтись после обновления. Инициализируйте счётчики нулём, обновляйте их в одном понятном месте и проверяйте формулу на известных примерах, например 0 из 10, 5 из 10 и 10 из 10."
    ]}
  ],
  3:[
    {title:"Выражение и порядок вычислений",paragraphs:[
      "Выражение состоит из значений, переменных и операторов и вычисляется в некоторое значение. Арифметические операторы выполняют вычисления, сравнения дают bool, а логические операции соединяют условия. Приоритет задаёт порядок по правилам языка, но длинная формула может оставаться трудной для чтения. Скобки помогают явно показать замысел и предотвращают ошибку, когда читатель неверно группирует части.",
      "Удобно мысленно разбивать формулу на именованные промежуточные значения. Например, отдельно вычислить количество оставшихся уроков, затем отношение и, наконец, процент. Это облегчает проверку каждого шага и чтение диагностики. Не смешивайте в одной строке ввод, сложную формулу и форматирование вывода, если можно дать действиям отдельные имена."
    ]},
    {title:"Арифметика и целочисленное деление",paragraphs:[
      "Операторы +, -, * и / применяются к числам, но тип операндов влияет на результат. Если оба операнда целые, деление возвращает целое значение и отбрасывает дробную часть к нулю. Поэтому 7 / 2 даёт 3. Для результата 3.5 один из операндов должен стать дробным ещё до деления; преобразование уже готового целого результата дробную часть не восстановит.",
      "Остаток % применим к целым числам и помогает проверять чётность, циклические позиции и разбиение на группы. Остаток от деления на ноль недопустим, поэтому делитель нужно проверять отдельно. Отрицательные значения требуют аккуратности: направление округления целочисленного деления и знак остатка могут влиять на логику, если задача допускает числа меньше нуля."
    ]},
    {title:"Сравнение и логические условия",paragraphs:[
      "Операторы <, <=, >, >=, == и != сравнивают значения и дают true или false. Символы = и == решают разные задачи: первый присваивает, второй проверяет равенство. Логические && и || объединяют условия, а ! меняет истинность. Правильно сгруппированные условия читаются как фраза: значение не меньше нуля и меньше размера массива.",
      "У && и || есть короткое замыкание: правая часть может не вычисляться, если результат уже известен. Это полезно, например, когда сначала проверяют, что указатель не пустой, а затем обращаются к объекту. Но не прячьте важные изменения состояния в условии: сложные побочные эффекты затрудняют понимание порядка выполнения."
    ]},
    {title:"Составные присваивания и изменение счётчика",paragraphs:[
      "Формы +=, -=, *= и /= объединяют вычисление с присваиванием и часто используются для накопителей. Запись total += value выражает, что к текущей сумме добавляется очередное значение. Перед циклом задайте начальное значение накопителя, а внутри изменяйте его ровно в том месте, где обрабатывается элемент. Так легче определить, что именно учитывает результат.",
      "Инкремент ++ и декремент -- меняют целочисленную переменную на единицу. Префиксная форма изменяет значение до использования выражения, постфиксная сохраняет старое значение как результат выражения. В отдельной строке цикла различие обычно не влияет на логику; внутри более сложной формулы оно может быть неожиданным. Предпочитайте отдельные простые операции, пока не освоили их порядок."
    ]},
    {title:"Границы, диапазоны и надёжные вычисления",paragraphs:[
      "Проверяйте диапазон значений до вычислений, особенно при умножении, делении и использовании индексов. Переполнение знакового целого в C++ не является способом получить циклическое значение: это неопределённое поведение. Выбирайте тип с запасом, проверяйте допустимые входы и не выполняйте деление, пока не убедились, что знаменатель ненулевой.",
      "Чтобы проверить формулу, подберите примеры с разными свойствами: ноль, отрицательное значение, равные операнды, значения около предела и число, которое даёт дробный ответ. Запишите ожидаемое поведение каждого выражения до запуска. Такой набор тестов быстрее обнаруживает ошибку, чем повторение одного типичного случая, где неверная формула случайно даёт правильный результат."
    ]}
  ],
  4:[
    {title:"Ветвление как выбор алгоритма",paragraphs:[
      "Условная конструкция задаёт разные действия для разных состояний программы. Выражение в if должно давать логический результат; после проверки выполняется тело ветки или выбирается следующая альтернатива. Начинайте с формулировки правил задачи простыми словами, затем переводите каждое правило в сравнение. Так меньше риск перепутать границы или пропустить ситуацию.",
      "Ветка else не требует отдельного условия: она охватывает все случаи, которые не подошли раньше. Это удобно, когда варианты полностью покрывают вход. Если часть значений не допустима, не называйте её автоматически обычным результатом; отдельно проверьте корректность входа и покажите понятную реакцию на ошибку."
    ]},
    {title:"Логические выражения и диапазоны",paragraphs:[
      "Условие может включать несколько сравнений. Для диапазона часто нужно одновременно проверить нижнюю и верхнюю границы: число не меньше минимума и меньше максимума. В C++ нельзя записывать математическую цепочку сравнений как в тетради и ожидать, что она означает тот же интервал; сравните границы отдельно и соедините их логическим оператором.",
      "Короткое замыкание логических операторов позволяет располагать проверки в безопасном порядке. Сначала проверяют существование значения или корректность делителя, а затем выполняют операцию, для которой эта проверка важна. Вложенные скобки делают смысл составного условия яснее. Если выражение трудно прочитать, разбейте его на именованные bool-переменные."
    ]},
    {title:"Порядок веток else if",paragraphs:[
      "В цепочке else if условия проверяются по порядку, и выполняется первое подходящее тело. Поэтому сначала размещают более узкие или строгие случаи, а потом более общие. Если поставить общий диапазон первым, следующие ветки могут никогда не выполниться. Перед кодированием упорядочьте правила на бумаге и отметьте, какие области значений они покрывают.",
      "Проверьте, что между диапазонами нет дыр и пересечений, если задача требует полного разбиения. Для оценок полезно отдельно проверить ровно каждую границу, значение до неё и значение после неё. Такие тесты выявляют типичную ошибку на единицу, когда знак < заменён на <= или одно условие случайно включает соседний интервал."
    ]},
    {title:"Когда подходит switch",paragraphs:[
      "switch удобен, когда одно выражение сравнивают с несколькими конкретными целочисленными или перечислимыми вариантами, например с номером команды меню. Каждый case описывает отдельное значение, а default задаёт реакцию на неучтённый вариант. Это не универсальная замена if: интервалы и сложные логические условия обычно понятнее выражаются через if и else if.",
      "В классической форме switch выполнение может перейти из одного case в следующий, если не поставить break. Такое поведение иногда используют намеренно для нескольких одинаковых вариантов, но случайное пропускание break создаёт трудноуловимую ошибку. Для каждого case решите, должен ли он завершать выбор, объединяться с другим или сознательно продолжать выполнение."
    ]},
    {title:"Проектирование проверок и читаемость",paragraphs:[
      "Для каждой ветки задайте один характерный тест и минимум один тест границы. Если условие зависит от двух величин, проверьте случаи, где меняется каждая из них. Тест должен подтверждать правило задачи, а не повторять выражение из кода: иначе одна и та же ошибка может оказаться и в программе, и в ожидаемом ответе.",
      "Используйте фигурные скобки даже для одной команды: позже в ветку может добавиться ещё действие, а визуальная структура останется понятной. Не вкладывайте много условий в одну строку и избегайте повторного вычисления выражения, которое проще сохранить. Хорошая условная конструкция показывает логику предметной области, а не заставляет читателя разбирать загадочную комбинацию символов."
    ]}
  ],
  5:[
    {title:"Цикл и его состояние",paragraphs:[
      "Цикл повторяет тело, пока сохраняется условие продолжения. Чтобы понять его работу, отслеживайте состояние: значения счётчиков, накопителей и текущих данных. Перед первой итерацией задайте начальное состояние, на каждом шаге выполняйте полезную работу и изменяйте состояние так, чтобы цикл приблизился к завершению.",
      "Полезно сформулировать инвариант — утверждение, которое остаётся верным после каждого шага. При суммировании первых k значений накопитель должен содержать именно сумму обработанного префикса. Инвариант помогает проверить инициализацию, тело и финальный ответ отдельно; он также объясняет, почему цикл должен остановиться после нужного количества итераций."
    ]},
    {title:"Выбор между for, while и do-while",paragraphs:[
      "for хорошо подходит, когда есть счётчик и ясное число шагов: начальное значение, условие и изменение собраны рядом. while удобнее, когда количество повторений определяется состоянием или вводом. do-while проверяет условие после тела и поэтому выполняет его хотя бы один раз — это часто полезно для меню, которое должно показать первую команду.",
      "Выбирайте цикл по смыслу, а не по привычке. Если изменение счётчика спрятано в нескольких местах, условие завершения труднее проверить. Для чтения данных предпочтительна проверка результата самой операции чтения. В любом цикле убедитесь, что все допустимые пути изменяют состояние или выходят, иначе пользователь может попасть в бесконечное выполнение."
    ]},
    {title:"Счётчики, накопители и последовательности",paragraphs:[
      "Счётчик отвечает на вопрос «сколько раз» или «сколько элементов удовлетворяют правилу», а накопитель хранит результат объединения обработанных значений — сумму, произведение или другую агрегированную величину. Для суммы естественное начальное значение 0, для произведения 1. Начальные значения являются частью алгоритма, а не технической формальностью.",
      "При вычислении последовательности определите формулу очередного шага и данные, которые нужны для следующего. Проверьте первые несколько значений вручную и сравните с выводом программы. Для среднего храните отдельно сумму и количество; не делите на ноль, если элементов нет. Для таблиц задайте точные начало, конец и шаг счётчика."
    ]},
    {title:"Вложенные циклы и объём работы",paragraphs:[
      "Вложенный цикл начинает внутренний проход заново для каждой итерации внешнего. Такая структура естественно описывает таблицы, пары элементов и двумерные данные. Если внешний цикл делает n шагов, а внутренний — m, тело выполняется примерно n умножить на m раз. Это помогает оценить, будет ли решение быстрым при больших ограничениях.",
      "Пишите смысл каждого уровня рядом с его счётчиком: внешний выбирает строку, внутренний — столбец. Не используйте одинаковые имена для разных уровней. Проверяйте пустые размеры, первый и последний индекс. Если внутренняя работа повторяет неизменное вычисление, возможно, её можно вынести наружу; прежде убедитесь тестами, что результат не меняется."
    ]},
    {title:"break, continue и диагностика цикла",paragraphs:[
      "break немедленно завершает ближайший цикл, а continue пропускает остаток текущей итерации и переходит к следующей. Эти операторы полезны, когда завершающее условие или исключение делает дополнительную вложенность хуже читаемой. Но слишком много скрытых выходов затрудняет понимание того, сколько раз выполнится тело и в каком состоянии программа завершится.",
      "Типичные ошибки — неправильный знак границы, отсутствие изменения счётчика, неверное начальное значение и случайное изменение не той переменной. Выпишите таблицу трассировки: номер шага, состояние до тела, действие и состояние после тела. Начните с короткого диапазона, включая ноль и один элемент, затем проверьте верхнюю границу и более крупное значение."
    ]}
  ],
  6:[
    {title:"Коллекция, размер и индекс",paragraphs:[
      "Массив и вектор хранят последовательность однотипных значений; позиция элемента называется индексом. Нумерация начинается с нуля, поэтому последний индекс непустой коллекции равен size() минус один. Размер — это количество элементов, а не последний индекс. Смешение этих понятий часто приводит к обращению за границу или пропуску последнего элемента.",
      "Обычный встроенный массив имеет размер, известный при создании, а std::vector умеет менять длину и хранит свой текущий размер. Предпочитайте контейнеры стандартной библиотеки ручному управлению памятью. До чтения первого элемента проверьте, что коллекция не пуста; при обработке пользовательского индекса проверьте, что он не отрицателен и меньше размера."
    ]},
    {title:"Обход и алгоритмы над последовательностью",paragraphs:[
      "Обход означает обработать каждый элемент коллекции по заданному правилу. Индексный цикл нужен, если важна позиция или соседние элементы; range-based for проще, когда достаточно самого значения. Если элементы нужно менять, получите их по ссылке. Иначе переменная цикла будет копией, и изменения не затронут исходный контейнер.",
      "Сумма, подсчёт подходящих значений, поиск минимума и проверка наличия элемента строятся как проход с аккуратно выбранным состоянием. Для минимума и максимума начните с первого элемента непустого набора, а не с нуля. Так корректно обрабатываются отрицательные значения. Время простого прохода растёт пропорционально числу элементов."
    ]},
    {title:"std::vector: размер и изменение",paragraphs:[
      "vector автоматически управляет памятью и хранит элементы подряд. push_back добавляет значение в конец, size() сообщает текущую длину, а at(index) проверяет индекс во время выполнения. Оператор [] быстрее и привычен, но не выполняет такую проверку. Выбирайте способ доступа осознанно и не забывайте, что допустимы только индексы от нуля до size()-1.",
      "reserve выделяет место с запасом, но не увеличивает число доступных элементов: после reserve размер остаётся прежним. resize, напротив, меняет размер и создаёт или удаляет элементы. Это разные операции. При добавлении элементов динамически не сохраняйте ссылки или указатели на них без понимания, что изменение вектора может переместить его содержимое."
    ]},
    {title:"Строки как последовательность символов",paragraphs:[
      "std::string хранит текст и предоставляет длину, поиск и операции над фрагментами. Как и у контейнера, индексы начинаются с нуля, а доступ к символу допустим только внутри строки. Пустая строка имеет длину ноль, поэтому сначала проверьте длину перед чтением первого или последнего символа.",
      "Поиск подстроки возвращает позицию либо специальное значение string::npos. Проверьте результат до использования его как индекса. Ввод через >> останавливается на пробеле, тогда как getline читает строку целиком. Символы UTF-8 могут занимать несколько байтов, поэтому индекс std::string не всегда совпадает с номером видимой буквы русского текста."
    ]},
    {title:"Матрицы и тестирование коллекций",paragraphs:[
      "Двумерная коллекция требует двух координат: строки и столбца. Во вложенном цикле каждая координата ограничивается размером своего измерения. Прямоугольную таблицу нельзя считать квадратной без основания: количество строк и столбцов может различаться. При вычислении суммы строки или столбца сбрасывайте накопитель в нужном месте.",
      "Проверяйте пустую последовательность, один элемент, повторяющиеся значения, отрицательные числа и крайние позиции. Для матрицы добавьте случай одной строки и одного столбца. Такие входы быстро выявляют неверную границу цикла. Когда размер может быть большим, оценивайте сложность: один проход — O(n), а сравнение каждой пары — обычно O(n²)."
    ]}
  ],
  7:[
    {title:"Функция как контракт",paragraphs:[
      "Функция должна иметь понятную ответственность: например, преобразовать вход, найти максимум или вывести отчёт. Её контракт описывает, что вызывающий код обязан передать и какой результат получит. Имя, параметры и возвращаемый тип формируют этот интерфейс; реализацию можно менять, пока контракт соблюдается.",
      "Небольшие функции проще проверять отдельно и повторно использовать. Если тело одновременно читает ввод, вычисляет ответ и форматирует вывод, эти обязанности трудно тестировать по отдельности. Разделите получение данных, чистое вычисление и показ результата, если задача растёт. Тогда ошибку алгоритма можно локализовать, не разбирая весь ввод-вывод."
    ]},
    {title:"Параметры, аргументы и результат",paragraphs:[
      "Параметр — имя внутри объявления функции, аргумент — конкретное значение при вызове. Количество, тип и порядок аргументов должны соответствовать параметрам. Функция с типом результата, отличным от void, должна возвращать подходящее значение на каждом допустимом пути. Возврат значения делает результат явным и упрощает соединение функций в вычисления.",
      "Не возвращайте ссылку на локальную переменную: её время жизни заканчивается при выходе из функции. Для результата можно вернуть небольшое значение напрямую или вернуть контейнер. Если вход некорректен, выберите понятный контракт: проверка до вызова, логическое значение успеха, специальный тип результата или исключение — в зависимости от масштаба программы."
    ]},
    {title:"Передача по значению и ссылке",paragraphs:[
      "Передача по значению создаёт независимую копию аргумента. Она удобна для небольших типов и предотвращает случайное изменение исходной переменной. Для больших объектов копирование может быть дорогим; константная ссылка позволяет читать объект без копии и запрещает функции изменять его через этот параметр.",
      "Обычная ссылка-параметр даёт доступ к исходному объекту и может изменить его. Используйте её только тогда, когда изменение является частью контракта, и называйте функцию так, чтобы намерение было ясно. Не делайте каждый параметр ссылкой автоматически: интерфейс должен сообщать вызывающему коду, что именно может измениться."
    ]},
    {title:"Объявления, область видимости и декомпозиция",paragraphs:[
      "Объявление сообщает, что функция существует и как её вызывать; определение содержит тело. Когда функции разделены по файлам, компилятор должен видеть совместимое объявление до вызова, а компоновщик — найти определение. Несовпадение типов параметров или возвращаемого значения приводит к ошибке либо к сложным проблемам интерфейса.",
      "Локальная область видимости ограничивает имена тем блоком, где они нужны. Это уменьшает число случайных зависимостей и облегчает чтение. Делите большую программу на функции по смыслу, передавайте данные явно и избегайте глобального изменяемого состояния. Каждая часть становится проще для тестирования и может развиваться независимо от деталей других частей."
    ]},
    {title:"Рекурсия, перегрузка и проверка функций",paragraphs:[
      "Рекурсивное решение вызывает ту же функцию для меньшей задачи. Обязательно определите базовый случай и докажите, что каждый рекурсивный шаг к нему приближается. Иначе вызовы будут накапливаться до исчерпания стека. Для больших входов цикл иногда безопаснее и эффективнее; рекурсию выбирают, когда она естественно выражает структуру задачи.",
      "Перегрузка позволяет нескольким функциям с одним именем принимать разные типы или наборы параметров, но возвращаемый тип сам по себе не различает варианты. Проверяйте функцию на обычных и граничных аргументах, включая равные значения и минимальный размер. Тестируйте контракт отдельно от ввода-вывода, чтобы повторное использование не требовало запуска всей программы."
    ]}
  ],
  8:[
    {title:"Объекты и адреса памяти",paragraphs:[
      "У каждой живой переменной есть значение и место хранения. Оператор взятия адреса получает указатель на это место; сам адрес не является копией значения. Адрес полезен, когда функция должна обратиться к исходному объекту, но не должен использоваться после окончания жизни этого объекта.",
      "Ссылка задаёт другое имя существующего объекта и должна быть связана с ним при создании. Указатель — отдельное значение, которое можно переназначить или оставить равным nullptr. Ссылка выражает обязательное наличие объекта, указатель — возможность отсутствия. Выбирайте представление по контракту, а не потому, что один синтаксис выглядит короче."
    ]},
    {title:"Разыменование и проверка указателей",paragraphs:[
      "Разыменование указателя обращается к объекту по адресу. Это безопасно только если указатель не равен nullptr и объект всё ещё существует. Проверяйте условие до чтения или записи. Инициализируйте указатели явно; случайное значение не становится корректным адресом от того, что компилятор не сообщил об ошибке.",
      "Указатель не хранит размер массива и не знает, сколько элементов доступно. Арифметика указателей допустима лишь внутри одного массива и не должна выходить за его пределы. Для последовательностей используйте vector или span-подобный интерфейс, передающий размер вместе с данными. Это делает границы явными и уменьшает вероятность ошибки."
    ]},
    {title:"Время жизни и висячие ссылки",paragraphs:[
      "Время жизни объекта — период, когда его память и значение действительны. Локальный объект уничтожается при выходе из блока; возвращённый наружу указатель или ссылка на него становятся висячими. Не сохраняйте адрес временного объекта в структуре, которая переживёт исходный блок.",
      "Ошибки времени жизни часто не проявляются сразу: программа может вывести правдоподобный результат, а затем сломаться после небольшого изменения. Поэтому проверяйте владение явно и не полагайтесь на то, что память случайно сохранила старое значение. Когда объект нужен дольше текущего вызова, передайте владение подходящему контейнеру или владельцу."
    ]},
    {title:"Динамическая память и RAII",paragraphs:[
      "Динамическая память позволяет создавать объекты с временем жизни, которое не совпадает с одной локальной областью. Ручное выделение и освобождение требует аккуратно покрыть все пути выхода, включая ошибки и ранний return. Если забыть освобождение, возникает утечка; если освободить дважды или обратиться после освобождения — повреждение памяти.",
      "RAII связывает ресурс с временем жизни объекта-владельца: конструктор получает ресурс, деструктор освобождает его автоматически. Контейнеры стандартной библиотеки уже применяют эту идею к памяти, поэтому vector обычно предпочтительнее сырого массива с new. В C++ сначала выбирают тип-владелец и только потом пишут низкоуровневый код, если он действительно нужен."
    ]},
    {title:"Умные указатели и безопасная модель владения",paragraphs:[
      "unique_ptr обозначает единственного владельца динамического объекта. Владение можно передать перемещением, после чего прежний владелец больше не управляет ресурсом. shared_ptr подходит, если несколько частей программы действительно разделяют время жизни одного объекта; лишние совместные владельцы затрудняют понимание момента освобождения.",
      "Цикл shared_ptr может удерживать объекты в памяти навсегда, потому что каждый владелец ждёт освобождения другого. weak_ptr наблюдает за объектом, не продлевая его жизнь. Не используйте умный указатель только ради того, чтобы передать обычное значение: предпочтительнее стековый объект, ссылка или контейнер. Владение должно быть заметно из интерфейса функции."
    ]}
  ],
  9:[
    {title:"Типы, объекты и моделирование данных",paragraphs:[
      "Структура или класс описывает пользовательский тип: какие данные и операции объединены в понятную сущность. Объект — конкретное значение этого типа, со своим состоянием. Начинайте моделирование с требований: какие свойства нужно хранить, какие действия разрешены и какие состояния считаются корректными.",
      "Выбирайте имена, отражающие предметную область, и не добавляйте поле только потому, что его легко объявить. Например, Student может хранить имя и оценки, а метод вычисления среднего должен определить поведение для пустого списка. Модель должна помогать сохранять правила программы, а не просто заменять набор несвязанных переменных."
    ]},
    {title:"Инкапсуляция и инварианты",paragraphs:[
      "Инкапсуляция закрывает внутреннее состояние и предоставляет операции, через которые оно меняется. Это позволяет проверять ограничения в одном месте. Инвариант — условие, которое должно оставаться истинным для объекта после каждой завершённой операции: например, количество мест не может быть отрицательным.",
      "Публичные поля позволяют любому коду записать произвольное значение и нарушить инвариант. Закрытые поля и методы дают типу контроль над допустимыми переходами. Не делайте метод ради каждого поля без смысла; интерфейс должен отражать полезные действия. Хороший объект не только хранит данные, но и помогает не допустить некорректное состояние."
    ]},
    {title:"Конструкторы и композиция",paragraphs:[
      "Конструктор задаёт исходное состояние объекта. Инициализируйте поля списком инициализации и проверяйте входные параметры до того, как объект станет доступен остальной программе. Если объект невозможно создать корректно, лучше сообщить об ошибке при создании, чем хранить частично настроенное состояние и проверять его в каждом методе.",
      "Композиция связывает объекты отношением «содержит»: например, библиотека содержит список книг. Она позволяет заменять внутренние части и использовать уже проверенные типы. Предпочитайте композицию, если сущность просто использует другую. Наследование выражает более сильное отношение «является» и требует, чтобы производный объект действительно подходил вместо базового."
    ]},
    {title:"Наследование и динамический полиморфизм",paragraphs:[
      "Виртуальная функция позволяет выбрать реализацию по фактическому типу объекта, даже если доступ к нему идёт через ссылку или указатель на базовый класс. Это удобно для набора взаимозаменяемых обработчиков или фигур. Но виртуальный интерфейс становится обязательством: реализация наследника должна сохранять обещанное базовым классом поведение.",
      "Если объект удаляют через указатель на базовый класс, базовому типу нужен виртуальный деструктор. Полиморфизм добавляет вопросы владения и времени жизни, поэтому используйте его, когда действительно нужны варианты реализации. Для небольшого набора данных простой enum и условие могут быть понятнее сложной иерархии."
    ]},
    {title:"Исключения и качество интерфейса",paragraphs:[
      "Исключение сообщает, что операция не смогла выполнить обычный контракт и управление следует передать обработчику выше. Перехватывайте подходящий тип по константной ссылке и добавляйте контекст, который поможет понять причину. Пустой catch скрывает проблему и оставляет программу в неизвестном состоянии.",
      "Перегружайте операторы, только если смысл действия естественно совпадает с привычным смыслом оператора. Иначе названный метод яснее и допускает более явный контракт. Проверяйте класс через публичный интерфейс: создайте объект, выполните допустимые операции, попробуйте граничные значения и убедитесь, что его инварианты сохраняются."
    ]}
  ],
  10:[
    {title:"Файловый поток и состояние операции",paragraphs:[
      "Файл позволяет сохранить данные между запусками, но работа с ним может завершиться ошибкой из-за пути, прав доступа или состояния диска. ifstream предназначен для чтения, ofstream — для записи, fstream может сочетать режимы. После открытия проверьте состояние потока, прежде чем считать операцию успешной.",
      "Потоки являются объектами с состоянием: ошибки чтения или записи отражаются в флагах, а конец файла — отдельное событие. Объект потока закрывается автоматически при выходе из области видимости благодаря RAII. Не нужно вручную управлять файловым ресурсом, если стандартный поток уже обеспечивает безопасное закрытие."
    ]},
    {title:"Формат данных и надёжное чтение",paragraphs:[
      "Перед сохранением определите формат, который можно однозначно прочитать позже. Для простых учебных данных подходят строки с разделителями, если сами поля не содержат неоднозначных разделителей. Для более сложного набора нужны явные правила экранирования или структурированный формат. Запишите пример файла до реализации парсера.",
      "Оператор >> удобен для последовательных слов и чисел, getline — для целой строки. Цикл должен проверять успех самой операции чтения; проверка eof до чтения часто обрабатывает последнюю строку дважды или пропускает её. Разбирайте данные по шагам и отдельно реагируйте на пустые, неполные и некорректные записи."
    ]},
    {title:"Запись, перезапись и ошибки",paragraphs:[
      "Режим открытия определяет, будет ли содержимое добавлено в конец или прежний файл заменён. Это важное поведение, которое стоит выбрать явно. После записи проверьте поток, если сохранение обязательно для корректности программы. Не показывайте сообщение «успешно», пока запись не завершилась и данные не прошли базовую проверку.",
      "Для важных результатов подумайте, что делать при частичной записи или ошибке закрытия. В небольшом учебном проекте достаточно проверить открытие и состояние потока после вывода; в более серьёзной программе может понадобиться временный файл и безопасная замена. Сообщение об ошибке должно объяснять, какое действие не удалось, не раскрывая лишнюю внутреннюю информацию."
    ]},
    {title:"Планирование и структура проекта",paragraphs:[
      "Начинайте проект с сценариев использования: какие команды вводит пользователь, какие данные появляются и какой результат он ожидает. Для каждого сценария определите обычный путь, ошибочный ввод и пустые данные. Это превращает расплывчатую идею в проверяемый список требований и помогает выбрать минимальный полезный вариант.",
      "Разделяйте получение ввода, правила работы с данными, файловое хранение и вывод. Тогда изменение формата файла не требует переписывать алгоритм, а правила можно проверять без ручного ввода. Когда проект вырастает, объявления типов и функций размещают в заголовках, реализации — в cpp-файлах, а сборка соединяет их в программу."
    ]},
    {title:"Итоговый проект: сборка, тесты и развитие",paragraphs:[
      "Реализуйте проект небольшими завершёнными этапами: сначала запуск и одно основное действие, затем хранение данных, обработка ошибочных команд и удобный вывод. После каждого этапа запускайте предыдущие проверки. Такой вертикальный срез даёт работающий результат раньше и не оставляет все сложные части на самый конец.",
      "Подготовьте тесты для пустого файла, одной записи, нескольких записей, неизвестной команды и ошибки открытия. Проверьте повторный запуск: данные должны сохраняться именно так, как обещает программа. После этого улучшайте структуру и сообщения. В отчёте проекта опишите цель, формат хранения, ограничения и известные случаи, которые приложение не поддерживает."
    ]}
  ]
};

const COURSE_FOUNDATION_READINGS = {
  1:[
    {title:"Модель программы: вход, состояние и результат",paragraphs:[
      "Программа — это точное описание преобразования входных данных в результат. До кода сформулируйте три вещи: что пользователь или тест передаёт программе, какие правила применяются к этим данным и что именно должно появиться на выходе. Например, для подсчёта сдачи нужны цена, внесённая сумма и правило для случая, когда денег недостаточно. Если эти условия не определены, даже синтаксически правильный код может решать не ту задачу.",
      "Алгоритм — конечная последовательность однозначных шагов. Для суммы чисел это может быть: начать с нуля, прочитать очередное число, прибавить его к накопителю, повторить для всех чисел, вывести сумму. Компьютер выполняет именно эту последовательность, а не замысел автора. Поэтому полезно вручную пройти алгоритм на маленьком входе и записать состояние переменных после каждого шага."
    ]},
    {title:"Из чего состоит программа на C++",paragraphs:[
      "Исходный файл обычно заканчивается на .cpp. Директива #include подключает объявления библиотек; например, <iostream> делает доступными потоки ввода и вывода. Имя std::cout состоит из пространства имён std и объекта cout. Такая запись показывает источник имени и помогает не смешивать библиотечные средства с собственными функциями и переменными.",
      "Функция main — начальная точка консольной программы. Круглые скобки относятся к объявлению функции, а фигурные скобки ограничивают её тело. Операторы внутри выполняются по порядку, если условие или цикл не меняет этот порядок. Большинство операторов завершается точкой с запятой; пропущенный знак, лишняя скобка или неверное имя нарушают грамматику языка и останавливают сборку."
    ]},
    {title:"Переменные, типы и ввод-вывод в первой программе",paragraphs:[
      "Переменная связывает имя с хранимым значением, а тип сообщает компилятору, какие значения и операции допустимы. int подходит для целых счётчиков, double — для приближённых дробных вычислений, bool — для ответа «да/нет», std::string — для текста. Объявление задаёт тип и имя, инициализация — первое определённое значение. Не используйте переменную, пока не задали ей осмысленное начальное состояние.",
      "std::cin >> value читает очередное значение, а std::cout << value отправляет данные в вывод. Потоковый ввод разделяет значения пробелами и переводами строк; для текста с пробелами применяется std::getline. Формат вывода тоже часть задачи: если проверяющая система ждёт одно число, добавленная фраза может сделать ответ неверным. Разделяйте части результата пробелом или переводом строки, когда этого требует формат."
    ]},
    {title:"Компиляция, компоновка и запуск",paragraphs:[
      "Компиляция проверяет исходный текст и переводит его в объектный код; компоновка соединяет этот код с нужными библиотеками и другими частями программы. IDE обычно запускает эти этапы кнопкой, но понимание различий помогает разбирать ошибки. Сообщение о неизвестном имени или пропущенной скобке относится к коду; сообщение о недоступном компиляторе или библиотеке указывает на настройку сборки.",
      "Успешная сборка означает только то, что компилятор смог создать программу. Она не доказывает правильность алгоритма. Поэтому диагностику сборки и проверку результата выполняйте отдельно: сначала добейтесь запуска, затем проверьте известные входные данные и сравните фактический ответ с заранее рассчитанным."
    ]},
    {title:"Ошибки и систематическая проверка",paragraphs:[
      "Синтаксические ошибки не дают собрать программу; ошибки выполнения возникают уже при запуске; логические ошибки оставляют программу работающей, но дают неправильный результат. Читайте первую ошибку компилятора и проверяйте указанное место вместе с предыдущей строкой: компилятор иногда обнаруживает последствие пропущенного символа позже, чем он был пропущен. Исправляйте по одной причине и собирайте повторно.",
      "Набор проверок должен включать обычный пример, минимальные допустимые данные и границы из условия. Если считается среднее, проверьте один элемент и нулевое количество, если оно возможно. Перед запуском запишите ожидаемый результат, затем проследите промежуточные значения. Так можно определить первый шаг, где фактическое состояние расходится с алгоритмом, а не угадывать исправление."
    ]}
  ],
  2:[
    {title:"Переменная — имя, тип и время жизни значения",paragraphs:[
      "Объявление переменной имеет форму «тип имя»; инициализация сразу задаёт начальное значение, например int lessons = 8;. Имя должно описывать смысл, а не расположение в памяти: completedLessons легче проверить, чем x. Переменная доступна только в своей области видимости — обычно внутри блока между фигурными скобками, где она объявлена. Чем меньше область жизни и число мест изменения, тем проще понять состояние программы.",
      "Присваивание изменяет уже созданное значение, тогда как инициализация создаёт переменную сразу с начальным состоянием. Эти действия визуально похожи, но выражают разный этап работы. В C++ предпочтительно явно инициализировать переменную при объявлении: тогда дальнейшие вычисления не зависят от неопределённого начального содержимого. Константные значения объявляйте const, чтобы запретить случайное изменение."
    ]},
    {title:"Целые числа, диапазоны и переполнение",paragraphs:[
      "Тип int хранит целые числа в ограниченном диапазоне; точные границы зависят от реализации и платформы. Для больших целых значений обычно выбирают long long. Выбирать тип следует по максимальным значениям из условия, а не по тому, что текущий пример помещается. При умножении важно проверить тип операндов: если произведение вычисляется в слишком узком типе, присваивание результата более широкой переменной не исправит уже случившееся переполнение.",
      "Количество объектов, индекс элемента и номер попытки обычно целые величины. Деньги можно хранить в целых минимальных единицах, например в центах, чтобы не накапливать погрешность двоичного представления дробей. Отрицательные значения и верхнюю границу тоже нужно учитывать: переполнение не является корректным способом обернуть число к началу диапазона."
    ]},
    {title:"Дробные, символьные, логические и строковые типы",paragraphs:[
      "double предназначен для приближённых дробных вычислений. Многие десятичные дроби представляются внутри компьютера с небольшой погрешностью, поэтому две вычисленные дроби не всегда надёжно сравнивать оператором точного равенства. Для измерений обычно сравнивают разность с допустимой погрешностью. bool содержит только true или false и естественно представляет результат проверки.",
      "char хранит один символ, а std::string — последовательность символов; для string подключают <string>. Одинарные кавычки используются для символьного литерала ('A'), двойные — для строки (\"Алия\"). Типы важны не только для размера: они задают смысл данных и разрешённые операции. Например, сложение строк соединяет текст, а сложение чисел вычисляет сумму."
    ]},
    {title:"Преобразование типов и вычисления",paragraphs:[
      "Когда операнды имеют разные типы, C++ применяет правила преобразования. Иногда оно происходит автоматически, но может потерять информацию: преобразование дробного числа в int отбрасывает дробную часть. Явный static_cast показывает намерение программиста, но не делает любое значение безопасным. Убедитесь, что преобразуемое число помещается в целевой тип и что потеря точности допустима.",
      "Типы операндов влияют на вычисление до присваивания. Если 3 и 8 имеют тип int, выражение 3 / 8 даст 0; помещение результата в double не вернёт отброшенную дробь. Для дробного ответа преобразуйте один операнд до деления: static_cast<double>(3) / 8. Это принципиально для процентов, средних значений и коэффициентов."
    ]},
    {title:"Константы, ввод и форматирование",paragraphs:[
      "const фиксирует значение после его инициализации и документирует намерение не менять его. Так оформляют коэффициенты и пределы. auto выводит тип из выражения, но не отменяет необходимости понимать, какой тип получился; для простых значений явный тип часто обучает лучше. Ввод через std::cin может завершиться неудачей, если фактические данные не соответствуют ожидаемому типу, поэтому перед вычислением проверяйте результат чтения.",
      "Оператор >> читает одно значение или слово до пробела; std::getline читает всю строку. Если после >> сразу вызвать getline, в потоке может остаться перевод строки от предыдущего ввода. Пробелы, точность дробного вывода и лишний текст важны для формата ответа. Форматируйте число только согласно требованиям задачи и проверяйте результат на числе с дробной частью."
    ]}
  ],
  3:[
    {title:"Выражение, оператор и тип результата",paragraphs:[
      "Выражение — часть кода, которая вычисляет значение: например, price * count или score >= 60. Оператор задаёт действие, а тип операндов определяет правила вычисления и тип результата. Арифметические операции обычно дают число, сравнение — bool, логические операции соединяют булевы значения. Чтобы разобраться в длинной формуле, отметьте тип каждого операнда и поэтапно вычислите подвыражения.",
      "Приоритет операторов определяет группировку, но полагаться на память о сложных правилах не нужно: скобки показывают структуру явно. Например, (a + b) * c отличается от a + b * c. Именованные промежуточные значения могут быть ещё яснее: сначала вычислить subtotal, затем применить taxRate. Это упрощает отладку и не даёт формуле превратиться в загадочную строку."
    ]},
    {title:"Арифметика, деление и остаток",paragraphs:[
      "Операторы +, -, * и / работают с числами. При делении двух целых чисел дробная часть отбрасывается к нулю: 7 / 2 равно 3. Если нужен результат 3.5, один из операндов должен стать дробным до деления. Оператор % возвращает остаток целочисленного деления; его используют для чётности, разбиения на группы и периодических циклов.",
      "Деление и остаток на ноль недопустимы — делитель надо проверить до операции. Следите и за диапазоном промежуточного результата: две большие величины могут дать слишком большое произведение, даже если итоговая переменная имеет более широкий тип. При отрицательных числах дополнительно выясните, какое поведение ожидает условие задачи, особенно при вычислении остатка."
    ]},
    {title:"Сравнение и логическая алгебра",paragraphs:[
      "Операторы <, <=, >, >=, == и != сравнивают значения. Одиночный = присваивает, двойной == проверяет равенство; подмена одного другим — частая причина ошибок. Результат сравнения имеет тип bool. Оператор && означает «и», || — «или», ! меняет истинность. Например, индекс корректен, если index >= 0 && index < size.",
      "&& и || используют короткое замыкание. Для A && B выражение B не вычисляется, если A уже ложно; для A || B правая часть пропускается, если A истинно. Это полезно, например, чтобы сначала проверить допустимость значения, затем использовать его. Составные логические выражения группируйте скобками и формулируйте словами, чтобы проверить, что код соответствует условию."
    ]},
    {title:"Присваивание, изменение состояния и инкремент",paragraphs:[
      "Оператор присваивания сохраняет новое значение в изменяемой переменной. Составные формы total += value и count -= 1 читаются как изменение текущего состояния. Инкремент ++i и декремент --i увеличивают или уменьшают значение на единицу. Префиксная форма сначала меняет переменную; постфиксная i++ выдаёт старое значение выражения и затем меняет переменную.",
      "В отдельной строке обе формы инкремента обычно оставляют одинаковое итоговое значение, но внутри сложных выражений разница важна и способна запутать порядок действий. Не меняйте одну переменную несколько раз в одном выражении. Избегайте скрытых изменений внутри условий: явные отдельные строки проще трассировать и проверять."
    ]},
    {title:"Безопасная сборка формул и типичные ошибки",paragraphs:[
      "Перед вычислением определите диапазоны исходных данных и результата. Целочисленное деление, переполнение, деление на ноль и потеря дробной части возникают не из-за «неправильной математики», а из-за конкретных правил типов. Выберите типы до операции и преобразуйте операнд до вычисления, если нужен другой результат.",
      "Проверьте формулу вручную на простом наборе, на нуле, отрицательных значениях и граничных числах, если они допустимы. Если ответ неверен, сохраните промежуточные выражения в отдельных переменных и сравните каждое с ручным расчётом. Форматируйте результат отдельно от вычислений: это помогает различить ошибку формулы и ошибку вывода."
    ]}
  ],
  4:[
    {title:"Условие и выбор пути выполнения",paragraphs:[
      "Условная конструкция меняет обычный порядок выполнения: программа вычисляет логическое условие и выбирает блок. В простом случае if запускает блок при истинном условии, а else — при ложном. Условие должно выражать вопрос задачи, например score >= 60. Сначала сформулируйте правило словами, затем выберите операторы сравнения и проверьте, включены ли границы.",
      "Фигурные скобки объединяют несколько команд в один блок. Используйте их даже для одной команды: так последующее добавление строки не меняет случайно логику. Условия могут быть вложенными, но глубокая вложенность затрудняет чтение. Часто яснее объединить простые проверки логическими операторами или вынести сложную проверку в отдельную bool-переменную с содержательным именем."
    ]},
    {title:"Сравнения и составные условия",paragraphs:[
      "Сравнения возвращают true или false. Важно различать строгое > и включающее границу >=; для интервала от 0 до 100 включительно проверка должна учитывать оба конца. Условие диапазона обычно соединяет нижнюю и верхнюю границы через &&. Для нескольких разрешённых вариантов, например двух допустимых команд, применяют ||.",
      "Порядок и группировка логических частей имеют значение. Прочитайте выражение как предложение и поставьте скобки вокруг связанных проверок. Проверьте случаи, когда истинна только одна часть, а также когда обе части ложны. Для сложных правил полезна таблица истинности или перечень примеров: он показывает, не пропущен ли вариант и не пересекаются ли категории."
    ]},
    {title:"if, else if и порядок правил",paragraphs:[
      "Цепочка if / else if / else проверяет условия сверху вниз; выполняется первый подходящий блок, остальные условия цепочки уже не проверяются. Поэтому сначала размещайте более узкие условия, затем общие. Если поставить общий диапазон первым, он может перехватить значения, которые должны попасть в специальную категорию.",
      "Ветвь else означает «все оставшиеся случаи», а не автоматически «ошибка». Решите, допустимы ли оставшиеся значения. Если вход может быть некорректным, обработайте его явно. Для шкалы оценок проверяйте каждую границу и соседние значения: при пороге 60 полезны 59, 60 и 61."
    ]},
    {title:"switch и выбор из фиксированного набора",paragraphs:[
      "switch подходит, когда одно целочисленное или перечислимое выражение сравнивается с конечным набором конкретных значений. Каждый case обозначает одно возможное значение, а default обрабатывает остальные варианты. Для произвольных диапазонов — например, «меньше 10» — обычно проще и яснее использовать if/else.",
      "В классической конструкции switch команда break завершает выбранную ветку. Если забыть её, выполнение может продолжиться в следующем case; иногда это сделано намеренно, но чаще является ошибкой. Перечислите все ожидаемые команды, добавьте default и проверьте как каждое известное значение, так и неизвестное."
    ]},
    {title:"Проверка полноты и граничных значений",paragraphs:[
      "Разбейте входные значения на категории и убедитесь, что каждый допустимый вариант попадает ровно в одну ветку. Если значение подходит двум правилам, победит первое; если не подходит ни одному, программа дойдёт до завершения без нужного действия. Это можно проверить таблицей: вход, истинные условия, выбранная ветка и ожидаемый результат.",
      "Особенно важны границы, потому что отличие между < и <= меняет поведение ровно на пороге. Тестируйте нижнюю границу, верхнюю и значения рядом с ними. Если условие зависит от нескольких признаков, переберите важные комбинации. Такой тестовый набор обнаруживает логические ошибки даже тогда, когда программа собирается и не выдаёт ошибок выполнения."
    ]}
  ],
  5:[
    {title:"Повторение, итерация и условие остановки",paragraphs:[
      "Цикл повторно выполняет блок команд. Каждый проход называется итерацией. Чтобы цикл был корректен, заранее определите начальное состояние, условие продолжения, действие на каждом шаге и состояние, при котором работа завершается. Если переменная условия не меняется в нужном направлении, программа может зациклиться. Вручную проследите хотя бы первые шаги и момент выхода.",
      "Для цикла полезно сформулировать инвариант — утверждение, которое остаётся верным после каждой итерации. Например, после обработки первых i элементов переменная total содержит сумму именно этих элементов. Инвариант помогает проверить инициализацию, тело и конечный результат, а не просто наблюдать, что программа «вроде работает»."
    ]},
    {title:"for, while и do-while",paragraphs:[
      "for объединяет инициализацию счётчика, условие продолжения и шаг в одной строке; его удобно использовать, когда известен диапазон повторений. Например, i от 0 до n-1 перебирает n элементов. while проверяет условие перед телом и подходит, когда число шагов заранее неизвестно, например чтение до конца ввода.",
      "do-while проверяет условие после выполнения тела, поэтому тело выполняется минимум один раз. Выбирайте цикл исходя из требуемого поведения, а не привычки. Для каждого варианта определите, что происходит при нуле повторений. Ошибка на единицу часто появляется из-за неясности, включена ли верхняя граница, поэтому заранее укажите первый и последний индекс."
    ]},
    {title:"Счётчики, накопители и проход по диапазону",paragraphs:[
      "Счётчик отвечает на вопрос «сколько раз» или «какой сейчас шаг»; накопитель хранит объединённый результат, например сумму. Перед циклом счётчик или сумма получают начальное значение. Внутри тела каждую переменную обновляйте в соответствующем месте: если сумма увеличивается до проверки элемента, в неё попадут неподходящие значения.",
      "Для поиска максимума или минимума сначала задайте корректного кандидата. Инициализация нулём неверна, если все допустимые значения отрицательны. Для непустого массива кандидатом может быть первый элемент, а пустой массив требует отдельной обработки. После цикла проверьте, что число итераций совпало с числом обработанных элементов."
    ]},
    {title:"Вложенные циклы и сложность",paragraphs:[
      "Вложенный цикл начинает заново проходить внутренний диапазон для каждой итерации внешнего. Это естественно для таблицы умножения и матриц: внешний счётчик выбирает строку, внутренний — столбец. Счётчики должны иметь понятные роли; обычно внутренний счётчик объявляют в его заголовке, чтобы он не использовался случайно после завершения.",
      "Если оба цикла выполняются примерно n раз, тело запускается примерно n умножить на n раз — квадратичное количество операций. Для маленьких таблиц это удобно, но для больших объёмов данных может стать медленным. Сначала измеряйте масштаб и выбирайте ясный алгоритм; затем, если нужно, ищите способ сократить число повторных проходов."
    ]},
    {title:"break, continue и диагностика циклов",paragraphs:[
      "break немедленно завершает ближайший цикл, а continue пропускает остаток текущей итерации и переходит к следующей. Они полезны для поиска первого совпадения или пропуска неподходящих данных, но несколько точек выхода затрудняют чтение. Убедитесь, что завершение цикла не оставляет алгоритм без нужного результата.",
      "Для проверки цикла используйте граничные количества: 0, 1 и несколько элементов. Посмотрите, не пропускается ли последний шаг и не выполняется ли лишняя итерация. Если цикл завис, проверьте, меняется ли переменная условия и достижима ли точка изменения. Таблица трассировки с номером итерации и значениями переменных часто сразу показывает ошибку."
    ]}
  ],
  6:[
    {title:"Коллекция, элемент и индекс",paragraphs:[
      "Массив или вектор — упорядоченная последовательность элементов одного типа. Размер сообщает количество элементов, индекс — позицию конкретного элемента. Индексация начинается с нуля: у коллекции из n элементов допустимы позиции 0...n-1. Следовательно, последний индекс не равен размеру. Доступ по недопустимому индексу может привести к неопределённому поведению или аварийному завершению.",
      "Перед чтением первого или последнего элемента проверьте, что коллекция не пуста. Если индекс пришёл от пользователя, проверьте также нижнюю и верхнюю границы. Не смешивайте индекс со значением: индекс 2 — это позиция, а значение в этой позиции может быть любым."
    ]},
    {title:"Встроенный массив и std::vector",paragraphs:[
      "Встроенный массив имеет фиксированную длину, заданную при создании. В современном C++ для коллекции, размер которой может меняться, обычно выбирают std::vector из заголовка <vector>. Вектор хранит размер, управляет памятью и позволяет добавлять элементы через push_back. Это безопаснее и понятнее, чем вручную выделять память для обычного учебного списка.",
      "size() возвращает число элементов; reserve выделяет запас памяти, но не увеличивает размер, а resize меняет число доступных элементов. Эти операции не взаимозаменяемы. Оператор [] не проверяет границы, а at(index) выполняет проверку. Добавление элементов может переместить содержимое вектора, поэтому не сохраняйте указатель или ссылку на элемент дольше, чем это безопасно."
    ]},
    {title:"Обход, поиск и агрегирование",paragraphs:[
      "Обход — обработка каждого элемента по очереди. Индексный цикл нужен, когда важны позиции или соседние элементы; цикл for по диапазону проще, когда достаточно значения. Если элементы нужно менять, используйте ссылку в переменной цикла, иначе изменится лишь копия. Выбирайте форму цикла по смыслу, чтобы было видно, обходите ли вы все значения или изменяете коллекцию.",
      "Сумма, подсчёт подходящих элементов и поиск строятся на состоянии, обновляемом при каждом элементе. Для суммы начальное значение 0 естественно; для максимума лучше взять первый элемент непустой коллекции. Поиск должен определить результат при отсутствии совпадения. Обычный полный проход требует времени порядка n, то есть число действий растёт вместе с числом элементов."
    ]},
    {title:"Строки как последовательность текста",paragraphs:[
      "std::string хранит последовательность символов и поддерживает длину, соединение, поиск и доступ по индексу. Пустая строка имеет длину 0, поэтому обращение к первому символу до проверки размера недопустимо. Поиск подстроки возвращает позицию или специальное значение std::string::npos; перед использованием позиции проверьте, что совпадение найдено.",
      "Оператор >> читает одно слово, а std::getline читает всю строку до перевода строки. Если сначала выполнялся >>, в потоке может остаться перевод строки; его нужно обработать перед чтением следующей полной строки. Для русского текста есть особенность: UTF-8-символ может занимать несколько байтов, поэтому индекс string не всегда соответствует номеру видимой буквы."
    ]},
    {title:"Матрицы, границы и надёжная обработка",paragraphs:[
      "Двумерная таблица имеет строки и столбцы, поэтому для обработки обычно нужны два цикла. Первый индекс отвечает за строку, второй — за столбец; границы каждого цикла должны соответствовать размеру именно этого измерения. Матрица необязательно квадратная. При суммировании одной строки или столбца сбрасывайте накопитель в правильный момент.",
      "Проверяйте пустой контейнер, один элемент, повторяющиеся значения, отрицательные числа и крайние допустимые индексы. Для матрицы протестируйте также одну строку и один столбец. Сначала добейтесь правильного прохода и только затем оптимизируйте. Повторный полный проход внутри цикла часто даёт квадратичное время там, где достаточно одного линейного прохода."
    ]}
  ],
  7:[
    {title:"Функция как отдельная часть решения",paragraphs:[
      "Функция — именованный блок, который выполняет одну понятную задачу. Её объявление содержит тип результата, имя и список параметров; тело в фигурных скобках описывает действия. Вызов функции передаёт управление в это тело, а return завершает вызов и при необходимости возвращает значение. Функции помогают разделить алгоритм на части, которые можно читать и проверять отдельно.",
      "Полезная функция имеет ясную ответственность и не скрывает неожиданных действий. Функция вычисления среднего не должна незаметно читать с клавиатуры или печатать меню. Если разделить ввод, вычисление и вывод, вычислительную часть можно протестировать с разными данными без запуска всего интерфейса."
    ]},
    {title:"Параметры, аргументы и возвращаемое значение",paragraphs:[
      "Параметр — переменная, указанная в объявлении функции; аргумент — фактическое значение при вызове. Их количество, порядок и тип должны соответствовать. Тип результата задаётся перед именем функции. Функция, возвращающая не void, должна вернуть значение на каждом допустимом пути; иначе контракт неполон и компилятор обычно предупредит об этом.",
      "Возвращаемое значение подходит для результата вычисления; параметр-ссылка может использоваться, когда функция должна изменить переданный объект. Выберите один понятный способ передачи результата. Не возвращайте ссылку или указатель на локальную переменную: её время жизни заканчивается при выходе из функции, и вызывающий код получит недействующий объект."
    ]},
    {title:"Передача по значению и по ссылке",paragraphs:[
      "При передаче по значению функция получает копию. Изменение параметра не меняет исходный аргумент; для небольших чисел это просто и безопасно. Для крупного объекта копирование может быть дорогим, поэтому его можно передать как const T&: функция читает исходный объект без копии и не может менять его через этот параметр.",
      "T& передаёт доступ к исходному объекту и позволяет его изменить. Такой интерфейс должен быть оправдан задачей и очевиден вызывающему коду. Не превращайте все параметры в ссылки автоматически. Если объект может отсутствовать, ссылка не подходит, потому что ссылка обязана обозначать существующий объект; выберите интерфейс, который явно выражает возможность отсутствия."
    ]},
    {title:"Область видимости, объявления и разбиение на файлы",paragraphs:[
      "Локальные переменные видны в блоке, где объявлены, и исчезают при выходе из него. Параметры видны внутри тела функции. Такая область видимости ограничивает случайный доступ и помогает понять, откуда взялось значение. Глобальные изменяемые переменные создают скрытые зависимости между функциями и усложняют тестирование, поэтому передавайте нужные данные явно.",
      "Объявление функции сообщает её интерфейс, а определение содержит реализацию. В проекте из нескольких файлов объявление обычно помещают в заголовок, реализацию — в файл исходного кода. Сигнатуры должны совпадать, а компоновщик должен найти определение. Разделяйте программу по ответственности, но не создавайте отдельную функцию для каждой тривиальной строки."
    ]},
    {title:"Контракты, перегрузка и рекурсия",paragraphs:[
      "Контракт функции описывает допустимые входные данные и гарантию результата. Например, поиск максимума требует непустой последовательности либо должен явно сообщать, что она пуста. Тестируйте функцию на обычных и граничных данных отдельно от пользовательского ввода. Так проще увидеть, нарушена ли логика функции или ошибка находится в подготовке данных.",
      "Перегрузка позволяет нескольким функциям иметь одно имя при различающихся параметрах; различие только в возвращаемом типе не создаёт допустимую перегрузку. Рекурсия — вызов функции самой себя для меньшей задачи. У неё должен быть базовый случай и доказуемое движение к нему; иначе вызовы не закончатся. Для больших входов цикл может потребовать меньше памяти."
    ]}
  ],
  8:[
    {title:"Память, объект и адрес",paragraphs:[
      "Переменная — объект со значением и временем жизни. Пока объект существует, у него есть адрес в памяти. Оператор & перед переменной получает её адрес, а тип указателя показывает, на какой тип объекта он может указывать: int* — на int. Сам указатель хранит адрес, а не копию значения, и его нельзя безопасно использовать без понимания, какой объект находится по этому адресу.",
      "Объект может жить внутри блока, в контейнере или в динамической памяти. Его адрес допустимо использовать только пока сам объект существует и доступен. Передача адреса не продлевает время жизни объекта. Это основа безопасной работы с памятью: прежде чем сохранить или передать указатель, выясните, кто владеет объектом и как долго он гарантированно живёт."
    ]},
    {title:"Ссылка и указатель: разные обещания",paragraphs:[
      "Ссылка — другое имя существующего объекта; её нужно связать при создании, и после этого она не переназначается на другой объект. Указатель — самостоятельное значение, которое хранит адрес, может быть равным nullptr и может получить другой адрес. Поэтому ссылка выражает обязательное наличие объекта, а указатель подходит, когда объект может отсутствовать или адрес требуется менять.",
      "Оба инструмента позволяют работать с исходным объектом без копирования, но сообщают разный контракт. Для обязательного параметра функции часто яснее ссылка. Для необязательного объекта уместен указатель с проверкой nullptr. Выбор влияет не только на синтаксис: он помогает читателю понять, какие состояния должны обрабатываться."
    ]},
    {title:"Разыменование, nullptr и границы",paragraphs:[
      "Оператор * применённый к корректному указателю обращается к объекту: читает или меняет значение. До разыменования проверьте, что указатель не равен nullptr и что объект всё ещё существует. Проверка только на nullptr не обнаруживает устаревший адрес, поэтому необходимо отдельно соблюдать время жизни и владение.",
      "Указатель не знает размер последовательности. Арифметика указателей допустима только внутри соответствующего массива и не должна выходить за его границы. Для обычной коллекции используйте std::vector и передавайте размер вместе с данными, а не пытайтесь восстановить его из адреса. Индекс и длина являются частью корректного контракта доступа."
    ]},
    {title:"Время жизни и динамическое выделение памяти",paragraphs:[
      "Локальный объект уничтожается при выходе из содержащего его блока. Если вернуть указатель или ссылку на такой объект, вызывающая сторона обратится к уже завершившему жизнь объекту. Это висячая ссылка или указатель; ошибка может проявляться непредсказуемо, потому что память позднее может использоваться другими данными.",
      "Динамическое выделение создаёт объект, чьё время жизни не обязано совпадать с одной функцией. Ручная пара new/delete требует освободить память на каждом пути выхода и легко приводит к утечке, двойному освобождению или использованию после освобождения. Поэтому современный C++ предпочитает объекты с автоматическим временем жизни и стандартные контейнеры."
    ]},
    {title:"Владение ресурсом: RAII и умные указатели",paragraphs:[
      "RAII связывает ресурс с объектом-владельцем: ресурс приобретается при создании владельца и освобождается его деструктором. Так очистка выполняется автоматически даже при раннем return или исключении. std::vector управляет своей памятью; для единоличного владения динамическим объектом существует std::unique_ptr, который передаёт владение явно.",
      "std::shared_ptr нужен лишь тогда, когда несколько частей программы действительно разделяют время жизни одного объекта. Избыточное совместное владение затрудняет понимание освобождения, а циклическая цепочка shared_ptr может удержать память навсегда. Сначала выбирайте обычный объект или контейнер; сырой указатель обычно используют как невладеющее наблюдение, а не как собственный менеджер памяти."
    ]}
  ],
  9:[
    {title:"Пользовательский тип и модель предметной области",paragraphs:[
      "Структура или класс позволяют дать имя группе связанных данных и операций. Тип описывает общую форму, а объект — конкретный экземпляр с собственным состоянием. Например, Student может иметь имя и список оценок; два объекта одного типа хранят разные данные, но пользуются одинаковыми правилами и методами.",
      "Хорошая модель отражает смысл задачи, а не просто переносит все поля в один контейнер. Определите, какие значения обязательны, какие состояния допустимы и какие действия выполняются над сущностью. Это помогает решить, должны ли данные быть открытыми, какие методы нужны и где поддерживать целостность состояния."
    ]},
    {title:"Поля, методы и инкапсуляция",paragraphs:[
      "Поля хранят состояние объекта, методы задают связанные с ним действия. Оператор точка обращается к члену конкретного объекта; внутри метода используется собственное состояние текущего экземпляра. public объявляет доступную часть интерфейса, private скрывает детали от внешнего кода. Сокрытие не является самоцелью: оно позволяет менять внутреннее устройство без изменения кода, который пользуется типом.",
      "Инкапсуляция означает, что объект контролирует изменения своего состояния через понятный интерфейс. Если баланс не может быть отрицательным, публичное поле позволяет обойти правило, а метод deposit/withdraw может проверять допустимость операции. Чем меньше внешний код знает о внутреннем представлении, тем легче поддерживать инварианты."
    ]},
    {title:"Конструктор и валидное состояние объекта",paragraphs:[
      "Конструктор выполняется при создании объекта и задаёт начальные значения его членов. Хорошая конструкция создаёт объект сразу в допустимом состоянии, чтобы пользователю не приходилось вызывать несколько методов в правильном порядке. Если тип требует обязательных данных, передайте их конструктору и не оставляйте поля случайно неинициализированными.",
      "Инвариант — правило, которое должно оставаться истинным для объекта на протяжении его жизни, например положительное количество страниц или корректный диапазон оценки. Каждый публичный метод обязан сохранять этот инвариант. Константный метод, помеченный const, обещает не менять наблюдаемое состояние объекта и может вызываться для const-объекта."
    ]},
    {title:"Композиция, наследование и полиморфизм",paragraphs:[
      "Композиция строит объект из других объектов: Library содержит книги, а Course может содержать уроки. Отношение «имеет» часто естественнее и проще, чем наследование. Наследование выражает отношение «является» и полезно, когда производный тип действительно можно использовать везде, где ожидается базовый.",
      "Полиморфизм через виртуальные методы позволяет вызывать общее поведение через базовый интерфейс, а конкретный объект выбирает реализацию во время выполнения. Базовый контракт должен быть достаточно точным, чтобы все наследники его соблюдали. Если код постоянно выясняет конкретный тип через проверки, возможно, общий интерфейс спроектирован плохо и стоит предпочесть композицию."
    ]},
    {title:"Перегрузка, исключения и ответственность класса",paragraphs:[
      "Перегрузка оператора позволяет типу поддержать привычную операцию, но смысл должен оставаться ожидаемым: сложение двух векторов должно действительно означать сложение, а не отправку письма. Если операция неочевидна или имеет побочные эффекты, лучше назвать метод явно. Пользовательский интерфейс должен облегчать чтение, а не прятать поведение.",
      "Исключения применяются для сообщения о ситуации, при которой операция не может выполнить свой контракт, например файл не удалось открыть. Класс не должен перехватывать ошибку и молча выдавать правдоподобное неверное значение. Решите, кто отвечает за ошибку, какие ресурсы нужно освободить и в каком состоянии объект останется после неудачной операции."
    ]}
  ],
  10:[
    {title:"Файловый поток и жизненный цикл файла",paragraphs:[
      "Файловый ввод-вывод в C++ выполняется потоками из <fstream>. std::ifstream читает, std::ofstream записывает, std::fstream может выполнять оба действия. При создании потока указывают путь и при необходимости режим открытия. Поток нужно проверить сразу после открытия: файл может отсутствовать, путь быть недоступным или прав записи не хватать.",
      "Файловый поток является объектом и закрывает ресурс при уничтожении благодаря RAII. Это не отменяет проверки операций: запись может завершиться ошибкой и после успешного открытия, например из-за заполненного диска. Закрытие файла вручную бывает полезно, чтобы проверить финальный статус и гарантировать завершение записи до перехода к следующему шагу."
    ]},
    {title:"Чтение данных и разбор формата",paragraphs:[
      "Оператор >> извлекает значения, разделённые пробельными символами; getline читает строку до перевода строки. Выбирайте способ чтения по формату файла. Если строки содержат пробелы, посимвольное чтение токенов может разрушить структуру записи. Если в одной программе смешаны >> и getline, учитывайте оставшийся перевод строки перед чтением следующей полной строки.",
      "Проверяйте результат чтения, а не только факт открытия. Файл может быть пустым, оборванным или содержать данные неверного типа. Не используйте переменные после неудачного чтения как будто они заполнены. Для каждой записи определите обязательные поля, допустимые диапазоны и реакцию на неполную строку: остановить обработку с сообщением, пропустить запись или предложить исправить файл."
    ]},
    {title:"Запись, режимы открытия и сохранность данных",paragraphs:[
      "Обычный ofstream часто открывает файл с заменой прежнего содержимого. Если нужно добавлять новые записи в конец, задайте режим std::ios::app. Выбор режима — часть требований программы: случайное усечение файла может удалить предыдущие результаты. До записи определите, нужно ли перезаписывать, дополнять или обновлять существующие данные.",
      "Записывайте данные в устойчивом формате с разделителями и понятным порядком полей. Для чисел и текста заранее решите, как обрабатывать пробелы, переводы строк и специальные символы. После записи проверьте состояние потока. Для важных данных может потребоваться временный файл и последующая замена, чтобы незавершённая запись не оставила частично сохранённый результат."
    ]},
    {title:"Ошибки, пути и тестирование файловых операций",paragraphs:[
      "Путь бывает относительным к текущей рабочей папке процесса или абсолютным. При запуске из IDE и из терминала текущие папки могут различаться, поэтому файл иногда создаётся не там, где ожидается. Выводите понятное сообщение с контекстом ошибки и проверяйте путь. Не выдавайте успешный результат, если поток находится в ошибочном состоянии.",
      "Тестируйте сценарии: файл есть и содержит корректные данные; файла нет; файл пуст; часть записи повреждена; запись запрещена. Для тестов используйте отдельные временные данные, чтобы не потерять реальные файлы. Убедитесь, что повторный запуск ведёт себя согласно выбранному режиму — заменяет старое содержимое или дописывает новое."
    ]},
    {title:"Структура итогового проекта и разбиение на модули",paragraphs:[
      "Перед написанием проекта выпишите функции, данные и сценарии использования, затем составьте минимальную работающую версию. Разделяйте ввод-вывод, правила предметной области и хранение данных, если это делает ответственность яснее. Функции должны иметь понятные параметры и результаты; пользовательский интерфейс не должен содержать копии одной и той же бизнес-логики.",
      "В проекте из нескольких файлов заголовок описывает интерфейс, а .cpp-файл содержит реализацию. Каждый модуль должен собираться в общей команде, а после чистой сборки нужно повторить проверки. Составьте тесты для обычного сценария и ошибок, проверьте сохранение и загрузку данных, затем обновите документацию запуска. Так итоговый проект будет воспроизводимым, а не только работающим на одной случайной сборке."
    ]}
  ]
};

const COURSE_THEORY_EXTENSIONS = {
  1:{title:"Самостоятельный цикл разработки",paragraphs:[
    "Удобно повторять одну и ту же последовательность: уточнить задачу, набросать алгоритм, написать минимальный код, собрать программу и проверить её на примерах. Если этапы смешаны, например код меняется одновременно с поиском причины ошибки, становится трудно понять результат эксперимента. Записывайте, что именно проверяете, и меняйте одну деталь за раз.",
    "После первой правильной версии перечитайте код как другой ученик: можно ли понять смысл имён, порядок действий и ожидаемый ввод без устных пояснений? Затем попробуйте сломать решение граничными данными и исправьте слабое место. Этот процесс не является признаком неудачи: профессиональная разработка тоже состоит из проверок, диагностики и небольших улучшений.",
    "Сохраняйте короткие рабочие примеры, которые можно запустить независимо. Они помогают проверить компилятор, синтаксис незнакомой конструкции или формулу без отвлекающего кода. Когда основы станут привычными, изучайте стандартную библиотеку и постепенно переносите повторяющиеся действия в функции. Главное — понимать, какую задачу решает каждый новый инструмент."
  ]},
  2:{title:"Переменные как модель предметной области",paragraphs:[
    "В программе переменная не просто ячейка памяти, а модель понятия из задачи. Например, количество пройденных уроков не должно храниться в дробном типе без причины, а дата не должна смешиваться с числом баллов. Когда каждому значению соответствует подходящий тип и имя, ошибочные операции становятся заметнее ещё до запуска.",
    "Отделяйте исходные данные от вычисленных. Если процент всегда можно получить из количества выполненных и общего количества уроков, хранение всех трёх значений создаёт возможность рассогласования. Пересчитывайте производную информацию в понятном месте. Для постоянных правил используйте именованные константы, чтобы изменение одного значения не требовало поиска одинаковых чисел по всему проекту.",
    "Обращайте внимание на время жизни переменной: временный результат нужен только внутри вычисления, а состояние пользователя может жить дольше одной функции. Чем уже область видимости, тем меньше случайных зависимостей. Перед тем как объявить новую переменную, спросите себя, кто её читает, кто меняет и когда значение перестаёт быть актуальным."
  ]},
  3:{title:"Трассировка выражений и промежуточные значения",paragraphs:[
    "Когда формула даёт неожиданный ответ, вычисляйте её по частям. Подставьте простые значения вручную, определите тип каждого подвыражения и проследите преобразования. В C++ внешний тип переменной результата не всегда влияет на то, как уже вычислялось выражение справа от знака присваивания. Поэтому важно смотреть на типы самих операндов.",
    "Например, если два целых числа сначала поделить, дробная часть будет потеряна до того, как результат попадёт в double. Чтобы изменить результат деления, преобразуйте один из операндов заранее. Этот принцип распространяется на целочисленные накопители и большие произведения: проверьте тип промежуточного значения, а не только тип последней переменной.",
    "Для длинных вычислений сохраняйте этапы в именованных переменных: это делает логику видимой и позволяет временно проверить каждый этап. Скобки помогают показать зависимость, но не заменяют ясную структуру. При отладке сравнивайте промежуточные результаты с ручным расчётом, а после исправления удалите временный диагностический вывод, если он нарушает формат ответа."
  ]},
  4:{title:"Проверка полноты правил и граничных случаев",paragraphs:[
    "Перед написанием ветвления перечислите все допустимые категории входа. Для целого диапазона удобно выписать интервалы и убедиться, что каждый допустимый элемент принадлежит ровно одному интервалу. Если один номер подходит двум веткам, порядок проверок определит результат; если не подходит ни одной — программа может не обработать допустимый ввод.",
    "Проверяйте правила отдельно от синтаксиса. Для каждой границы выберите значение прямо на ней и соседние значения по обе стороны. Если порог равен 60, полезны проверки 59, 60 и 61. Для составных условий дополните набор случаями, когда истинна только левая часть, только правая и обе части сразу.",
    "Когда условие зависит от нескольких независимых признаков, используйте таблицу решений, чтобы не забыть комбинации. После этого выбирайте самую читаемую конструкцию: if для диапазонов и отношений, switch для конечного набора фиксированных команд. Избегайте копирования одной и той же проверки в нескольких местах — вынесите её в понятный bool или отдельную функцию."
  ]},
  5:{title:"Трассировка состояния и доказательство остановки",paragraphs:[
    "Чтобы проверить цикл, составьте таблицу: номер итерации, значения переменных до тела, выполненное действие и значения после него. Так видно, почему первая итерация начинается именно с этого значения и когда условие станет ложным. Такая трассировка особенно помогает с накопителями, где итоговое значение зависит от всех предыдущих шагов.",
    "Для каждого цикла можно сформулировать две проверки. Первая — полезное свойство состояния после каждой итерации, например «сумма содержит ровно обработанные числа». Вторая — продвижение к остановке: счётчик меняется в правильном направлении и рано или поздно пересекает границу. Если продвижения нет, цикл может стать бесконечным.",
    "Проверьте ноль повторений, одну итерацию и последнюю допустимую итерацию. Для вложенных циклов отдельно отслеживайте оба счётчика; сброс внутреннего счётчика должен происходить при каждом новом внешнем шаге. Если можно выйти несколькими способами, отметьте, какое состояние остаётся после break и какой результат алгоритм возвращает."
  ]},
  6:{title:"Построение алгоритма обработки коллекции",paragraphs:[
    "Для любой операции над коллекцией сначала определите, что является результатом: новый контейнер, одно найденное значение, количество совпадений или сводная величина. Затем выберите начальное состояние и правило обновления при обработке очередного элемента. Такой план одинаково хорошо работает для массива, вектора и строк, потому что отделяет идею алгоритма от способа хранения.",
    "В алгоритме поиска важно определить поведение, если совпадение отсутствует. В подсчёте — начать с нуля и увеличить результат только при выполнении условия. В поиске максимума — обработать пустой вход отдельно, иначе не существует первого кандидата. Эти решения должны следовать из требований и быть отражены в тестах.",
    "После реализации оцените стоимость по числу проходов. Один линейный проход обычно проще и быстрее, чем повторный поиск для каждого элемента. Для небольших учебных данных это может быть незаметно, но при росте размера разница быстро увеличивается. Не усложняйте код преждевременно: сначала подтвердите правильность, затем улучшайте структуру по реальной необходимости."
  ]},
  7:{title:"Проверяемость и повторное использование функций",paragraphs:[
    "Функция полезна, если её можно понять и проверить отдельно. По возможности передавайте нужные данные параметрами и возвращайте результат, а не обращайтесь к скрытым глобальным переменным. Тогда одинаковый вход приводит к одинаковому результату, а тест может вызвать функцию без подготовки всей программы и без чтения с клавиатуры.",
    "Для каждой функции опишите предусловия и постусловия: что должно быть верно до вызова и что гарантируется после. Если функция сортирует оценки, предусловие может требовать корректно сформированный диапазон, а постусловие — упорядоченный результат с теми же элементами. Ясный контракт помогает понять, где именно нужно проверять вход.",
    "Старайтесь не делать функцию слишком длинной и не дробить её на бессмысленные обёртки. Хорошая граница появляется там, где есть отдельная ответственность или повторно используемый шаг. После изменения параметров и возвращаемого типа обновите все вызовы и тестируйте крайние случаи, чтобы изменения интерфейса не привели к скрытой ошибке."
  ]},
  8:{title:"Безопасная граница между адресом и владением",paragraphs:[
    "При работе с указателем задайте два отдельных вопроса: существует ли объект по этому адресу и кто отвечает за его время жизни? Проверка на nullptr отвечает только на первый вопрос частично: ненулевой указатель тоже может быть устаревшим. Владение должно быть выражено типом или контрактом, а не предполагаться по внешнему виду переменной.",
    "Функция, которая только читает объект, обычно может принять ссылку или указатель без владения; если объект обязателен, ссылка яснее. Если объект может отсутствовать, указатель или специальный тип результата явно обозначает это. Функция, которая создаёт и передаёт объект, должна показать, кому теперь принадлежит ресурс.",
    "Современные контейнеры и умные указатели автоматизируют управление временем жизни. Используйте сырой указатель для краткого наблюдения, а не для самостоятельного владения, если нет особой причины. Проверяйте все выходы из функции, включая исключение и ранний return: RAII гарантирует освобождение ресурса даже при таком завершении."
  ]},
  9:{title:"Согласованный интерфейс и эволюция класса",paragraphs:[
    "Публичный интерфейс класса — обещание вызывающему коду. Если метод допускает изменение баланса, он должен сохранять правила допустимого состояния; если метод только читает, отметка const сообщает это компилятору и читателю. Изменять внутреннее представление можно свободнее, если публичное поведение остаётся тем же.",
    "Не раскрывайте поля без необходимости и не заставляйте пользователя класса вручную выполнять несколько шагов, чтобы получить корректное состояние. Конструктор должен подготовить объект к использованию, а методы — выполнять осмысленные действия. Если операция может завершиться неудачей, определите, остаётся ли объект в прежнем состоянии или сообщает ошибку.",
    "При добавлении наследования проверьте, что базовый интерфейс описывает общий контракт, а не случайное совпадение имён. Наследники должны быть взаимозаменяемы в местах использования базового типа. Если приходится постоянно проверять конкретный тип, возможно, общий интерфейс спроектирован неверно и лучше применить композицию или явный вариант данных."
  ]},
  10:{title:"Повторяемый процесс сборки и проверки проекта",paragraphs:[
    "Итоговый проект проще завершить, если заранее определить минимальный набор функций и критерии готовности. Для каждой функции запишите пример корректного ввода, ожидаемый результат и реакцию на ошибку. Это помогает не добавлять новые возможности бесконечно и позволяет понять, когда первая версия действительно решает поставленную задачу.",
    "Собирайте проект одной воспроизводимой командой или описанной последовательностью действий. Убедитесь, что все нужные исходные файлы подключены, заголовки не зависят от случайного порядка включения, а предупреждения сборки прочитаны. После чистой пересборки выполните тесты заново — старый исполняемый файл может скрыть проблему в новой версии исходника.",
    "Хранение в файле требует проверок не только в момент открытия, но и при разборе содержимого. Предполагайте, что файл может быть пустым, неполным или создан предыдущей версией программы. Не заменяйте испорченные данные молча значениями по умолчанию, если это скрывает проблему. Покажите понятное сообщение и сохраните возможность исправить вход."
  ]}
};

function renderCourseTheory(course){
  const sections=COURSE_THEORY_READINGS[course.id];
  const extension=COURSE_THEORY_EXTENSIONS[course.id];
  if(!sections||!extension)return "";
  const reading=[...sections,extension];
  return `<details class="course-theory"><summary><span>Подробная теория курса</span><small>${reading.length} разделов для углублённого чтения</small></summary><div class="course-theory-content">
    ${reading.map(section=>`<article class="course-theory-section"><h3>${esc(section.title)}</h3>${section.paragraphs.map(paragraph=>`<p>${esc(paragraph)}</p>`).join("")}</article>`).join("")}
  </div></details>`;
}

const LESSON_TOPIC_KEYS = {
  2:["variables","integer-types","floating-bool","strings","constants","casts","input","formatting"],
  3:["arithmetic","modulo","comparison","logic","precedence","compound","increment"],
  4:["if","branching","else-if","logic","ternary","switch","boundaries"],
  5:["loops","for","while","accumulators","nested-loops","break-continue","loop-errors","tables"],
  6:["arrays","traversal","min-max","vector","strings","text-processing","matrix"],
  7:["functions","parameters","value-parameters","reference-parameters","overload","scope","recursion","decomposition"],
  8:["addresses","references","pointers","dereference","pointer-arrays","dynamic-memory","smart-pointers"],
  9:["classes","methods","encapsulation","constructors","composition","inheritance","polymorphism","operator-overload","exceptions"],
  10:["file-streams","read-files","write-files","file-errors","project-planning","modules","project-design","project-implementation"]
};

const LESSON_FOUNDATION_SECTION_INDEXES = {
  1:[0,1,2,3,4],
  2:[0,1,2,4,4,3,4,4],
  3:[0,1,1,2,0,3,3],
  4:[0,0,2,1,0,3,4],
  5:[0,1,1,2,3,4,4,3],
  6:[0,2,2,1,3,3,4],
  7:[0,1,2,2,4,3,4,3],
  8:[0,1,1,2,2,3,4],
  9:[0,1,1,2,3,3,3,4,4],
  10:[0,1,2,3,4,4,4,4]
};

const TOPIC_STUDY_GUIDES = {
  variables:{theory:"Переменная связывает понятное имя с областью памяти, где хранится значение. Сначала выбирают тип, затем имя и начальное значение: так компилятор знает, какие операции допустимы. Инициализируйте переменные сразу — чтение неопределённого значения приводит к ошибочному поведению. Имена вроде lessonCount яснее, чем x.",code:`int lessonCount = 8;\nint completed = 3;\ndouble progress = completed * 100.0 / lessonCount;\nstd::cout << progress << \"%\\n\";`,breakdown:["Тип int хранит целое число, double — дробное.","Знак = задаёт начальное значение.","100.0 заставляет выполнить дробное деление, а не целочисленное.","Имена переменных объясняют, что именно хранится."],exercise:"Создайте переменные для количества задач, решённых задач и процента успеха. Вычислите процент через double и выведите понятную подпись.",edge:"нулевое общее количество задач",quiz:{question:"Почему переменную важно инициализировать до чтения?",options:["Чтобы в ней было определённое начальное значение","Чтобы компилятор сам выбрал любое значение","Чтобы переменная стала константой"],correct:0,explanation:"Инициализация задаёт предсказуемое значение и исключает чтение неопределённого состояния."}},
  "integer-types":{theory:"Тип int предназначен для целых чисел в ограниченном диапазоне. Для более крупных значений используют long long, а размер конкретного типа не стоит угадывать: ориентируйтесь на требования задачи и проверяйте возможные пределы. Целочисленная арифметика может переполниться, если результат не помещается в тип.",code:`long long population = 8'000'000'000LL;\\nlong long doubled = population * 2;\\nstd::cout << doubled << '\n';`,breakdown:["Суффикс LL указывает компилятору тип long long для литерала.","Переменная и литерал должны поддерживать нужный диапазон.","При умножении крупных значений проверяйте, что промежуточный результат тоже помещается.","Разделители цифр помогают читать большие числа и не меняют значение."],exercise:"Прочитайте два больших целых числа, сложите их и проверьте граничные значения из условия задачи. Объясните, почему int может быть недостаточен.",edge:"значение рядом с верхней границей типа",quiz:{question:"Что следует сделать, если значения могут быть больше диапазона int?",options:["Выбрать подходящий более широкий тип и проверить границы","Оставить int и надеяться на результат","Заменить числа строками без необходимости"],correct:0,explanation:"Тип выбирают по допустимому диапазону; для больших целых обычно рассматривают long long."}},
  "floating-bool":{theory:"Тип double представляет приближённые дробные числа: некоторые десятичные дроби нельзя точно записать в двоичном формате. Поэтому сравнение двух вычисленных дробей на точное равенство часто ненадёжно. Тип bool хранит только true или false и подходит для ответа на вопрос или результата сравнения.",code:`double price = 19.90;\ndouble discount = 0.15;\ndouble total = price * (1.0 - discount);\nbool affordable = total < 20.0;\nstd::cout << total << ' ' << affordable << '\\n';`,breakdown:["Суффикс .0 гарантирует, что выражение вычисляется с дробными значениями.","Сравнение total < 20.0 возвращает bool.","Не полагайтесь на точное равенство двух результатов вычислений типа double.","Для количества предметов используйте целый тип, а не double."],exercise:"Вычислите среднее трёх оценок и сформируйте bool-переменную, показывает ли среднее значение проходной балл.",edge:"сравнение дробных значений и порог ровно на границе",quiz:{question:"Какой тип хранит логическое значение true или false?",options:["bool","double","char"],correct:0,explanation:"bool предназначен для логических значений и результатов сравнений."}},
  strings:{theory:"Тип char хранит один символ, например 'A', а std::string — последовательность символов. Для string подключают заголовок <string>. Одинарные кавычки обозначают символ, двойные — строковый литерал. Ввод через std::cin останавливается на пробеле; для целой строки используют std::getline.",code:`#include <iostream>\n#include <string>\n\nint main() {\n    std::string fullName;\n    std::getline(std::cin, fullName);\n    std::cout << \"Здравствуйте, \" << fullName << '\\n';\n}`,breakdown:["std::string хранит текст переменной длины.","std::getline читает всю строку, включая пробелы.","std::cin >> fullName прочитал бы только первое слово.","Строки выводятся через std::cout так же, как числа."],exercise:"Считайте полное имя и название курса двумя отдельными строками, а затем выведите приветствие, сохранив пробелы.",edge:"пустая строка и текст с несколькими словами",quiz:{question:"Как прочитать строку целиком вместе с пробелами?",options:["std::getline(std::cin, text)","std::cin >> text","std::cout << text"],correct:0,explanation:"std::getline читает символы до конца строки, включая внутренние пробелы."}},
  constants:{theory:"Константа — значение, которое нельзя переназначить после инициализации. Ключевое слово const выражает это намерение и помогает компилятору находить случайные изменения. auto выводит тип из инициализатора, но не отменяет необходимости писать понятный код; const auto сочетает вывод типа с запретом изменения.",code:`const int maxAttempts = 3;\nint attempts = 0;\n++attempts;\nstd::cout << attempts << \" из \" << maxAttempts << '\\n';`,breakdown:["const ставится перед типом и требует инициализировать значение.","maxAttempts нельзя изменить после создания.","attempts остаётся обычной переменной, потому что она меняется.","Имена констант должны ясно показывать смысл ограничения."],exercise:"Опишите константой проходной балл, посчитайте баллы ученика и выведите, превышает ли результат порог.",edge:"попытка изменить константу и значение ровно на пороге",quiz:{question:"Что произойдёт при попытке присвоить новое значение const-переменной?",options:["Компилятор сообщит об ошибке","Значение изменится только один раз","Переменная автоматически станет строкой"],correct:0,explanation:"const запрещает повторное присваивание после инициализации."}},
  casts:{theory:"Преобразование типа меняет представление значения. Неявные преобразования могут быть удобными, но иногда теряют данные: например, при переводе дробного числа в int дробная часть отбрасывается. Явное преобразование показывает намерение читателю; используйте static_cast, когда преобразование предусмотрено логикой.",code:`int completed = 3;\nint total = 8;\ndouble percent = static_cast<double>(completed) / total * 100;\nstd::cout << percent << \"%\\n\";`,breakdown:["Если выполнить completed / total как int, получится 0.","static_cast<double> превращает делимое в дробное число до деления.","Результат сохраняется в double.","Преобразование не исправляет значения, выходящие за допустимый диапазон."],exercise:"Вычислите среднее целочисленных значений с дробной частью. Покажите разницу между делением int и явным преобразованием.",edge:"деление целых чисел до преобразования результата",quiz:{question:"Когда нужно преобразовать completed в double для вычисления процента?",options:["До деления, чтобы избежать целочисленного результата","После деления, чтобы вернуть потерянную дробь","Преобразование не влияет на деление"],correct:0,explanation:"Преобразование должно участвовать в самом выражении деления."}},
  input:{theory:"std::cin читает токены из стандартного потока ввода: пробелы и переводы строк разделяют значения. Несколько переменных можно заполнить цепочкой операторов >>. Если тип входных данных не совпадает с переменной, поток может перейти в состояние ошибки; для простых учебных программ полезно проверять успешность чтения.",code:`int hours;\nint minutes;\nif (std::cin >> hours >> minutes) {\n    std::cout << hours << \" ч \" << minutes << \" мин\\n\";\n} else {\n    std::cout << \"Ожидались два целых числа\\n\";\n}`,breakdown:["Оператор >> извлекает значения в порядке слева направо.","Успешное чтение выражается состоянием потока.","Текст вместо целого числа может привести поток в ошибочное состояние.","В условии программы можно явно сообщить о неверном вводе."],exercise:"Прочитайте три числа, проверьте успешность ввода и выведите их сумму. Проверьте ввод корректных чисел и текст вместо числа.",edge:"неверный тип входных данных и неполная строка",quiz:{question:"Что проверяет условие if (std::cin >> value)?",options:["Успешно ли прочитано значение","Равно ли value нулю","Введён ли символ пробела"],correct:0,explanation:"Операция ввода возвращает поток, состояние которого позволяет проверить успешность чтения."}},
  formatting:{theory:"Для форматированного вывода удобно использовать std::fixed и std::setprecision из <iomanip>. Точность указывает количество знаков после десятичной точки при fixed. Формат вывода влияет только на отображение, а не на точность хранения значения. Для вывода нескольких полей можно использовать пробелы или табуляцию.",code:`#include <iomanip>\n#include <iostream>\n\nint main() {\n    double average = 4.375;\n    std::cout << std::fixed << std::setprecision(2) << average << '\\n';\n}`,breakdown:["<iomanip> содержит манипуляторы форматирования.","std::fixed задаёт фиксированное число знаков после точки.","std::setprecision(2) выводит два знака после точки в этом режиме.","Исходное значение average при форматировании не округляется и не перезаписывается."],exercise:"Выведите цену и средний балл с двумя знаками после точки, а целое количество предметов — без дробной части.",edge:"округление числа, заканчивающегося на 5, и форматирование целого",quiz:{question:"Что задаёт std::setprecision(2) вместе с std::fixed?",options:["Два знака после десятичной точки при выводе","Точность хранения всех переменных в программе","Два числа после каждой запятой"],correct:0,explanation:"При fixed число в setprecision задаёт количество цифр после десятичной точки при выводе."}},
  arithmetic:{theory:"Арифметические операторы +, -, * и / создают новые значения, не меняя операнды автоматически. Для целых чисел результат деления тоже целый: остаток отбрасывается. Скобки помогают показать предполагаемый порядок вычислений и защищают от неоднозначного чтения сложных выражений.",code:`int width = 7;\nint height = 4;\nint perimeter = 2 * (width + height);\nint area = width * height;\nstd::cout << perimeter << ' ' << area << '\\n';`,breakdown:["Сначала вычисляются выражения в круглых скобках.","Периметр прямоугольника равен удвоенной сумме сторон.","Площадь вычисляется умножением ширины на высоту.","Промежуточные значения тоже должны помещаться в выбранный тип."],exercise:"Прочитайте длину и ширину прямоугольника, вычислите площадь и периметр. Подберите тест, где стороны различаются.",edge:"нулевые стороны и большие произведения",quiz:{question:"Что делает выражение 2 * (width + height)?",options:["Вычисляет периметр прямоугольника","Вычисляет только площадь","Меняет значения width и height"],correct:0,explanation:"Периметр прямоугольника — сумма четырёх сторон, то есть 2 × (width + height)."}},
  modulo:{theory:"Оператор % возвращает остаток целочисленного деления. Он полезен для проверки делимости, разделения числа на цифры и повторяющихся циклов. Например, чётное число даёт остаток 0 при делении на 2. Операнд справа не должен быть нулём.",code:`int number = 27;\nint lastDigit = number % 10;\nbool isMultipleOfThree = number % 3 == 0;\nstd::cout << lastDigit << ' ' << isMultipleOfThree << '\\n';`,breakdown:["27 % 10 даёт последнюю цифру — 7.","Остаток number % 3 равен нулю, если число делится на 3 без остатка.","Сравнение результата с нулём возвращает bool.","Деление и остаток с делителем 0 недопустимы."],exercise:"Проверьте, делится ли введённое целое число на 2 и на 5. Отдельно решите, как трактовать отрицательные значения.",edge:"делитель 0 и отрицательное число",quiz:{question:"Как проверить, чётное ли неотрицательное число n?",options:["n % 2 == 0","n / 2 == 0","n * 2 == 0"],correct:0,explanation:"У чётного числа остаток от деления на 2 равен нулю."}},
  comparison:{theory:"Операторы ==, !=, <, >, <= и >= сравнивают значения и дают результат bool. Сравнение не меняет операнды. Для вещественных чисел точное равенство после вычислений может быть ненадёжным; для целых значений сравнение обычно прямолинейно. Выбирайте оператор по смыслу границы.",code:`int score = 72;\nbool passed = score >= 60;\nbool perfect = score == 100;\nstd::cout << passed << ' ' << perfect << '\\n';`,breakdown:[">= включает значение на самой границе 60.","== проверяет точное равенство.","Результат сравнения можно сохранить в bool или использовать в if.","Проверьте значение непосредственно ниже, ровно на границе и выше неё."],exercise:"Сформируйте три логических результата: балл ниже порога, равен порогу и выше порога. Проверьте граничные значения.",edge:"значение ровно на границе условия",quiz:{question:"Какой оператор включает равенство с порогом?",options:["<=","<","!="],correct:0,explanation:"Оператор <= означает «меньше или равно», поэтому включает сам порог."}},
  logic:{theory:"Логические операторы &&, || и ! объединяют или меняют логические значения. && истинно, только если истинны обе части; || — если истинна хотя бы одна. C++ использует короткое замыкание: правая часть может не вычисляться, если результат уже известен. Скобки делают составные условия понятнее.",code:`int age = 16;\nbool hasPermission = true;\nbool canEnter = age >= 16 && hasPermission;\nstd::cout << canEnter << '\\n';`,breakdown:["age >= 16 проверяет минимальный возраст.","&& требует, чтобы оба условия были истинными.","Скобки вокруг частей помогают читать более сложные выражения.","Короткое замыкание позволяет безопасно проверять условие перед потенциально опасным выражением."],exercise:"Проверьте доступ по возрасту и наличию разрешения. Добавьте второй допустимый способ входа через || и протестируйте все комбинации.",edge:"ложная первая часть && и истинная первая часть ||",quiz:{question:"Когда выражение A && B истинно?",options:["Когда истинны и A, и B","Когда истинно хотя бы одно","Когда оба значения ложны"],correct:0,explanation:"Логическое И требует истинности обеих частей."}},
  precedence:{theory:"У операторов есть приоритет: умножение выполняется раньше сложения, а сравнения — раньше логических связок. Не запоминайте длинные таблицы вместо ясного кода: группируйте смысловые части скобками. Скобки не меняют алгоритм, если поставлены правильно, но заметно снижают риск неверного понимания.",code:`int resultA = 2 + 3 * 4;\nint resultB = (2 + 3) * 4;\nstd::cout << resultA << ' ' << resultB << '\\n';`,breakdown:["В resultA сначала выполняется 3 * 4, затем прибавляется 2.","В resultB скобки заставляют сначала сложить 2 и 3.","Результаты равны 14 и 20 соответственно.","Скобки полезны даже там, где приоритет формально очевиден."],exercise:"Расставьте скобки в выражении проверки диапазона, чтобы явно показать сначала сравнения, затем логическое объединение.",edge:"смешение сравнений, && и || без скобок",quiz:{question:"Какой результат у 2 + 3 * 4?",options:["14","20","24"],correct:0,explanation:"Умножение имеет более высокий приоритет, поэтому сначала вычисляется 3 * 4."}},
  compound:{theory:"Составные присваивания +=, -=, *= и /= объединяют операцию с присваиванием: total += value эквивалентно total = total + value. Они удобны для обновления счётчиков и накопителей. Операнд слева должен быть изменяемой переменной, а целочисленное деление по-прежнему отбрасывает дробную часть.",code:`int total = 10;\ntotal += 4;\ntotal -= 3;\ntotal *= 2;\nstd::cout << total << '\\n';`,breakdown:["После += 4 значение total становится 14.","Затем -= 3 даёт 11.","Умножение на 2 через *= даёт 22.","Составная операция изменяет левую переменную."],exercise:"Смоделируйте баланс: прибавьте поступление, вычтите расход и выведите конечное значение. После каждого шага предскажите результат.",edge:"изменение const-переменной или деление на ноль через /=",quiz:{question:"Чему эквивалентна команда total += value?",options:["total = total + value","value = total + value","total == value"],correct:0,explanation:"Составное присваивание добавляет значение к переменной и сохраняет результат в ней."}},
  increment:{theory:"Операторы ++ и -- увеличивают и уменьшают переменную на единицу. Префиксная форма ++i сначала меняет значение, постфиксная i++ возвращает старое значение как результат выражения и затем меняет переменную. В отдельной строке обе формы обычно приводят к одному конечному значению; в сложном выражении лучше избегать неоднозначности.",code:`int i = 4;\nint oldValue = i++;\nint newValue = ++i;\nstd::cout << oldValue << ' ' << newValue << ' ' << i << '\\n';`,breakdown:["i++ сохраняет старое значение 4 в oldValue, затем увеличивает i до 5.","++i сначала увеличивает i до 6, затем даёт новое значение.","В конце oldValue равен 4, а newValue и i равны 6.","Не изменяйте одну переменную несколько раз в одном сложном выражении."],exercise:"Проследите по шагам значение счётчика для ++i и i++. Запишите таблицу значений до и после каждого выражения.",edge:"использование постфиксной формы внутри сложного выражения",quiz:{question:"Что возвращает выражение i++?",options:["Старое значение, затем увеличивает i","Сначала увеличивает i и возвращает новое","Всегда возвращает 0"],correct:0,explanation:"Постфиксный инкремент выдаёт прежнее значение, после чего увеличивает переменную."}},
  if:{theory:"Инструкция if выбирает блок, если выражение-условие истинно. Условие должно приводиться к логическому результату; обычно в нём используют сравнения. Фигурные скобки стоит писать даже для одной команды: так безопаснее добавлять новые действия и меньше риск изменить смысл ветки.",code:`int temperature = 18;\nif (temperature > 0) {\n    std::cout << \"Выше нуля\\n\";\n}`,breakdown:["Условие в круглых скобках вычисляется первым.","Тело в фигурных скобках выполняется только при истинном условии.","При temperature == 0 сообщение не выводится, потому что используется >.","Независимые ветки можно строить несколькими инструкциями if."],exercise:"Напишите проверку, выводящую сообщение, если число положительное. Протестируйте положительное, отрицательное число и ноль.",edge:"нулевое значение и точная граница сравнения",quiz:{question:"Когда выполняется тело if (value > 0)?",options:["Когда value строго больше нуля","Когда value равно нулю","При любом значении"],correct:0,explanation:"Оператор > не включает равенство нулю."}},
  branching:{theory:"if и else задают две взаимоисключающие ветки. После проверки условия выполняется ровно одна из них. Составные ветки позволяют сгруппировать несколько команд. Убедитесь, что ветка else действительно описывает все оставшиеся случаи, а не только один конкретный вариант.",code:`int number = 11;\nif (number % 2 == 0) {\n    std::cout << \"Чётное\\n\";\n} else {\n    std::cout << \"Нечётное\\n\";\n}`,breakdown:["Оператор % проверяет остаток от деления на 2.","Условие истинно только для чётного числа.","else выполняется, если условие ложно.","Для этого примера 11 попадёт в ветку «Нечётное»."],exercise:"Классифицируйте введённое число как чётное или нечётное. Добавьте обработку отрицательных чисел и нуля.",edge:"ноль и отрицательные чётные числа",quiz:{question:"Какой блок выполняется, если условие if ложно?",options:["Блок else","Оба блока","Ни один блок всегда"],correct:0,explanation:"При ложном условии выполняется альтернативная ветка else."}},
  "else-if":{theory:"Цепочка else if проверяет несколько условий по порядку. Как только найдено истинное условие, соответствующая ветка выполняется и остальные условия цепочки пропускаются. Поэтому порядок важен: сначала размещают более узкие или высокие пороги, затем общие случаи.",code:`int score = 86;\nif (score >= 90) std::cout << \"Отлично\";\nelse if (score >= 60) std::cout << \"Зачёт\";\nelse std::cout << \"Повторить\";`,breakdown:["При 86 первое условие ложно.","Второе условие score >= 60 истинно и выбирает «Зачёт».","До последней ветки программа уже не доходит.","Если переставить пороги, широкий диапазон может скрыть более точную проверку."],exercise:"Сделайте шкалу оценок из трёх диапазонов. Проверьте каждую границу и значения на единицу меньше и больше.",edge:"пороговые баллы 60 и 90",quiz:{question:"Почему пороги в цепочке else if проверяют сверху вниз?",options:["Первая истинная ветка завершает выбор","Все ветки запускаются одновременно","Последняя ветка проверяется первой"],correct:0,explanation:"В цепочке выполняется первая подходящая ветка; последующие условия пропускаются."}},
  ternary:{theory:"Тернарный оператор condition ? a : b выбирает одно из двух выражений и возвращает его значение. Он подходит для короткого простого выбора, например определения большего значения или подписи. Если ветки длинные или содержат несколько действий, обычный if/else читабельнее.",code:`int score = 58;\nstd::string result = score >= 60 ? \"Зачёт\" : \"Повторить\";\nstd::cout << result << '\\n';`,breakdown:["Сначала вычисляется условие score >= 60.","Если оно истинно, результатом выражения становится строка до двоеточия.","Иначе выбирается строка после двоеточия.","Тернарный оператор возвращает значение, поэтому его можно присвоить переменной."],exercise:"Выберите через тернарный оператор минимальное из двух чисел. Затем перепишите решение через if/else и сравните читаемость.",edge:"равные значения и вложенные тернарные операторы",quiz:{question:"Какое значение выбирается в выражении condition ? A : B, если condition ложно?",options:["B","A","Оба значения"],correct:0,explanation:"При ложном condition выбирается выражение после двоеточия."}},
  switch:{theory:"switch выбирает ветку по значению целочисленного или перечислимого выражения. Каждый case обозначает конкретное значение; break обычно завершает ветку, иначе управление перейдёт в следующую. default обрабатывает значения, которым не соответствует ни один case.",code:`int command = 2;\nswitch (command) {\n    case 1: std::cout << \"Старт\"; break;\n    case 2: std::cout << \"Настройки\"; break;\n    default: std::cout << \"Неизвестная команда\";\n}`,breakdown:["switch вычисляет command один раз.","case 2 выбирает ветку «Настройки».","break предотвращает переход в следующие case.","default срабатывает, если ни одно указанное значение не подошло."],exercise:"Создайте меню из трёх команд и обработайте все остальные значения через default. Проверьте каждую команду.",edge:"значение без соответствующего case и пропущенный break",quiz:{question:"Зачем обычно ставят break в конце ветки switch?",options:["Чтобы завершить switch и не провалиться в следующий case","Чтобы начать цикл заново","Чтобы проверить значение default"],correct:0,explanation:"Без break выполнение может продолжиться со следующей ветки."}},
  boundaries:{theory:"Граничные случаи — входные данные на краю допустимого диапазона или рядом с ним. Для условия x >= min && x <= max важно отдельно проверить min-1, min, max и max+1. Такие проверки находят ошибки в знаках < и <= и помогают убедиться, что диапазоны не пропускают значения.",code:`int age = 18;\nif (age >= 18 && age <= 100) {\n    std::cout << \"Допустимо\\n\";\n} else {\n    std::cout << \"Вне диапазона\\n\";\n}`,breakdown:["Обе границы включены благодаря >= и <=.","Оператор && требует, чтобы выполнялись обе проверки.","Возраст 18 попадёт внутрь диапазона; 17 — нет.","Допустимый диапазон и поведение вне его должны быть определены явно."],exercise:"Опишите диапазон допустимых оценок от 0 до 100 включительно. Создайте тесты для -1, 0, 100 и 101.",edge:"минимальная и максимальная допустимые границы",quiz:{question:"Какое значение входит в диапазон от 18 до 100 при проверке >= и <=?",options:["18","17","101"],correct:0,explanation:"Операторы >= и <= включают сами граничные значения."}},
  loops:{theory:"Цикл позволяет повторять действия, не копируя один и тот же код. У цикла есть условие продолжения, и каждое повторение называется итерацией. Перед циклом определите, сколько повторов нужно, что меняется на каждой итерации и при каком условии работа закончится.",code:`int count = 1;\nwhile (count <= 3) {\n    std::cout << \"Шаг \" << count << '\\n';\n    ++count;\n}`,breakdown:["Перед началом count равен 1.","Условие проверяется перед каждой итерацией.","В теле счётчик увеличивается, приближая цикл к завершению.","Когда count становится 4, условие ложно и цикл останавливается."],exercise:"Выведите N строк с номерами от 1 до N. До запуска предскажите число итераций для N=0, 1 и 4.",edge:"ноль повторений и изменение условия цикла",quiz:{question:"Что обязательно должно происходить, чтобы цикл с конечным числом шагов остановился?",options:["Условие в итоге должно стать ложным","Счётчик всегда должен уменьшаться","В теле должна быть команда cout"],correct:0,explanation:"Цикл завершает работу, когда условие продолжения становится ложным."}},
  for:{theory:"Цикл for объединяет начальную настройку, условие и шаг изменения в одной строке: for (инициализация; условие; шаг). Он особенно удобен для счётчика с известным диапазоном. Если изменить границу или шаг, пересчитайте число итераций и последний индекс.",code:`for (int i = 0; i < 4; ++i) {\n    std::cout << i << ' ';\n}`,breakdown:["i начинается с нуля.","Цикл выполняется, пока i < 4.","После каждой итерации ++i увеличивает счётчик.","На экран выводятся 0, 1, 2, 3 — четыре значения."],exercise:"Выведите квадраты чисел от 1 до N. Проверьте N=1 и убедитесь, что число N тоже включено.",edge:"включение последнего значения и пустой диапазон",quiz:{question:"Сколько раз выполнится for (int i = 0; i < 4; ++i)?",options:["4 раза","3 раза","5 раз"],correct:0,explanation:"Счётчик принимает значения 0, 1, 2 и 3 — всего четыре итерации."}},
  while:{theory:"while проверяет условие до входа в тело, поэтому тело может не выполниться ни разу. Это удобно, когда заранее неизвестно количество повторов и нужно продолжать до события или корректного ввода. Следите, чтобы тело изменяло состояние, влияющее на условие.",code:`int value = 0;\nwhile (value < 10) {\n    value += 3;\n}\nstd::cout << value << '\\n';`,breakdown:["Проверяется условие value < 10.","Значение меняется на 3 на каждой итерации.","После 0, 3, 6 и 9 получится 12.","Цикл закончит работу на первом значении, для которого условие ложно."],exercise:"Запрашивайте число, пока оно не станет положительным. Подумайте, как обработать ситуацию, когда ввод не является числом.",edge:"условие изначально ложно и ввод никогда не меняется",quiz:{question:"Может ли тело while не выполниться ни разу?",options:["Да, если условие изначально ложно","Нет, while всегда запускает тело один раз","Только если внутри есть break"],correct:0,explanation:"Условие while проверяется до тела."}},
  accumulators:{theory:"Счётчик хранит количество событий, а накопитель постепенно собирает сумму или другое итоговое значение. Перед циклом накопитель обычно инициализируют нейтральным значением: 0 для суммы, 1 для произведения. Обновляйте его ровно один раз за нужную итерацию.",code:`int sum = 0;\nfor (int number = 1; number <= 4; ++number) {\n    sum += number;\n}\nstd::cout << sum << '\\n';`,breakdown:["sum начинается с 0 — нейтрального значения для сложения.","На каждом шаге к сумме добавляется очередное число.","После цикла sum равен 1 + 2 + 3 + 4, то есть 10.","Если инициализировать сумму числом 1, итог будет завышен."],exercise:"Прочитайте N чисел, посчитайте их сумму и количество положительных. Проверьте случай, когда положительных значений нет.",edge:"пустой набор данных и неправильное начальное значение",quiz:{question:"С какого значения обычно начинают накопитель суммы?",options:["0","1","С первого числа без инициализации"],correct:0,explanation:"Ноль — нейтральный элемент сложения, поэтому сумма начинается с 0."}},
  "nested-loops":{theory:"Вложенный цикл запускается внутри тела внешнего. Для каждой итерации внешнего цикла внутренний выполняет полный проход. Если оба цикла проходят по n значениям, количество действий примерно n × n; поэтому особенно важно контролировать границы и объём работы.",code:`for (int row = 1; row <= 2; ++row) {\n    for (int column = 1; column <= 3; ++column) {\n        std::cout << row << ',' << column << ' ';\n    }\n    std::cout << '\\n';\n}`,breakdown:["Внешний цикл выбирает строку.","Внутренний цикл перебирает три столбца для каждой строки.","Всего выводятся 2 × 3 пары координат.","Перевод строки стоит после внутреннего цикла, поэтому он завершает строку таблицы."],exercise:"Постройте таблицу умножения от 1 до N с двумя циклами. Проверьте, что каждая строка имеет одинаковое число значений.",edge:"ошибочная граница внутреннего цикла и рост числа операций",quiz:{question:"Сколько раз тело внутреннего цикла выполнится при двух строках и трёх столбцах?",options:["6 раз","5 раз","3 раза"],correct:0,explanation:"Для каждой из двух строк внутренний цикл выполняется три раза: 2 × 3 = 6."}},
  "break-continue":{theory:"break немедленно завершает ближайший цикл, а continue пропускает оставшуюся часть текущей итерации и переходит к следующей. Эти команды полезны для раннего выхода или фильтрации, но чрезмерное применение усложняет контроль потока. Убедитесь, что после continue счётчик всё равно обновится.",code:`for (int i = 1; i <= 5; ++i) {\n    if (i == 3) continue;\n    if (i == 5) break;\n    std::cout << i << ' ';\n}`,breakdown:["При i == 3 команда continue пропускает вывод.","Для i == 5 break завершает цикл до вывода числа.","На экран попадут 1, 2 и 4.","Обе команды действуют только на ближайший цикл."],exercise:"Переберите числа от 1 до N, пропуская кратные 3, и завершите поиск при нахождении первого числа, делящегося на 7.",edge:"continue до шага обновления и вложенные циклы",quiz:{question:"Что делает continue?",options:["Пропускает остаток текущей итерации","Завершает всю программу","Выходит из всех вложенных циклов"],correct:0,explanation:"continue переходит к следующей итерации ближайшего цикла."}},
  "loop-errors":{theory:"Бесконечный цикл появляется, когда условие всегда истинно или состояние не меняется в нужную сторону. Ошибка на единицу возникает, когда число шагов или последний индекс рассчитаны неверно. Сначала выпишите первые значения переменных вручную, затем проверьте момент остановки и включение границ.",code:`for (int i = 0; i < 5; ++i) {\n    std::cout << i << ' ';\n}`,breakdown:["Начальное значение — 0.","Условие i < 5 допускает 0–4, то есть ровно пять итераций.","После печати 4 выполняется увеличение до 5.","Затем условие ложно, поэтому 5 не выводится."],exercise:"Исправьте цикл, который должен вывести все числа от 1 до 5, но сейчас пропускает последнее. Запишите трассировку до исправления и после.",edge:"пустой диапазон и ровно последняя допустимая итерация",quiz:{question:"Почему цикл for (int i = 0; i <= 5; ++i) выполняется шесть раз?",options:["Потому что значения от 0 до 5 включены","Потому что ++i увеличивает счётчик дважды","Потому что условие <= не проверяется"],correct:0,explanation:"В диапазоне от 0 до 5 включительно шесть целых значений."}},
  tables:{theory:"Повторяющиеся вычисления удобно оформлять циклом, а регулярный вывод — строить из счётчика и формулы. Перед написанием таблицы определите начало и конец диапазона, шаг и формат строк. Для нескольких измерений данных применяют вложенные циклы.",code:`int number = 4;\nfor (int multiplier = 1; multiplier <= 5; ++multiplier) {\n    std::cout << number << \" x \" << multiplier\n              << \" = \" << number * multiplier << '\\n';\n}`,breakdown:["Счётчик multiplier меняется от 1 до 5.","Каждая строка использует одно и то же исходное число.","Произведение вычисляется непосредственно при выводе.","Для таблицы всех чисел добавьте внешний цикл."],exercise:"Выведите таблицу умножения для числа, введённого пользователем, от множителя 1 до 10.",edge:"граница множителей и отрицательное либо нулевое число",quiz:{question:"Какой элемент нужно менять, чтобы получить следующую строку таблицы?",options:["Счётчик множителя","Тип данных cout","Заголовочный файл"],correct:0,explanation:"Счётчик задаёт очередной множитель и продвигает цикл."}},
  arrays:{theory:"Массив хранит фиксированное количество элементов одного типа рядом, а индекс первого элемента равен нулю. Для массива int values[5] допустимы индексы 0–4. Размер и индекс должны быть согласованы: чтение за границей — ошибка, которую язык не обязан автоматически обнаруживать.",code:`int scores[4] = {5, 4, 3, 5};\nstd::cout << scores[0] << ' ' << scores[3] << '\\n';`,breakdown:["Объявление задаёт тип элементов и длину массива.","Индексация начинается с нуля.","Последний допустимый индекс равен размеру минус один.","Инициализатор позволяет сразу задать значения элементов."],exercise:"Заполните массив из пяти оценок и выведите первую и последнюю. Не обращайтесь к индексу 5.",edge:"нулевая позиция и индекс, равный длине массива",quiz:{question:"Какой индекс у пятого элемента массива?",options:["4","5","0"],correct:0,explanation:"Индексы начинаются с нуля, поэтому пятый элемент имеет индекс 4."}},
  traversal:{theory:"Перебор последовательно обрабатывает каждый элемент коллекции. Индексный цикл даёт доступ к позиции, а range-based for удобен, когда нужен только элемент. Для изменения элементов range-based for должен получать ссылку, иначе цикл меняет лишь копию значения.",code:`int values[] = {2, 4, 6};\nfor (int value : values) {\n    std::cout << value << ' ';\n}`,breakdown:["Цикл по диапазону проходит по всем элементам без ручного индекса.","Переменная value в этой форме получает копию каждого элемента.","Если нужно изменить исходный элемент, используйте int& value.","Для индексного цикла условие должно ограничивать индекс размером."],exercise:"Увеличьте каждый элемент массива на единицу и выведите обновлённые значения. Сравните цикл по значению и цикл по ссылке.",edge:"изменение копии вместо исходного элемента",quiz:{question:"Как изменить элементы в range-based for?",options:["Получать каждый элемент по ссылке: int& value","Использовать отдельную копию int value","Убрать тип у переменной цикла"],correct:0,explanation:"Ссылка связывает переменную цикла с исходным элементом контейнера."}},
  "min-max":{theory:"Поиск минимума или максимума — это проход с кандидатом на ответ. Для непустой последовательности удобно начать с первого элемента, а не с произвольного нуля: данные могут быть отрицательными. На каждом шаге сравните текущий элемент с лучшим найденным.",code:`int values[] = {-8, -3, -11, -5};\nint maximum = values[0];\nfor (int value : values) {\n    if (value > maximum) maximum = value;\n}\nstd::cout << maximum << '\\n';`,breakdown:["Первый элемент задаёт корректный старт даже для отрицательных данных.","Каждое новое значение сравнивается с максимумом.","Если найдено большее значение, кандидат обновляется.","После полного прохода maximum содержит самый большой элемент."],exercise:"Найдите одновременно минимум и максимум массива. Отдельно определите, что делать, если коллекция пуста.",edge:"пустой массив и все отрицательные элементы",quiz:{question:"Почему максимум лучше инициализировать первым элементом массива?",options:["Так корректно обрабатываются и отрицательные значения","Так цикл можно не запускать","Первый элемент всегда является максимумом"],correct:0,explanation:"Начальное значение 0 ошибочно для массива, где все элементы отрицательны."}},
  vector:{theory:"std::vector — динамический контейнер, который хранит последовательность элементов и умеет менять размер. Метод size() возвращает число элементов, push_back добавляет значение в конец, а индексирование по-прежнему начинается с нуля. Для безопасного доступа по индексу можно использовать at(), который проверяет границу.",code:`#include <vector>\n\nstd::vector<int> values;\nvalues.push_back(4);\nvalues.push_back(9);\nstd::cout << values.size() << ' ' << values.at(1) << '\\n';`,breakdown:["Пустой vector можно постепенно наполнять.","push_back добавляет элемент в конец.","size() после двух добавлений равен 2.","at(1) обращается ко второму элементу и проверяет индекс."],exercise:"Считайте N оценок в vector, добавьте их через push_back и вычислите среднее. Проверьте N=0 до деления.",edge:"пустой вектор и обращение по индексу size()",quiz:{question:"Какой метод добавляет элемент в конец std::vector?",options:["push_back","size","at"],correct:0,explanation:"push_back добавляет новое значение в конец vector."}},
  "text-processing":{theory:"std::string поддерживает длину через size(), доступ к символу через индекс, поиск find() и изменение текста. Индекс символа начинается с нуля, как в массиве. Прежде чем брать подстроку или символ, проверьте длину и результат поиска: find возвращает специальное значение string::npos, если совпадения нет.",code:`#include <string>\n\nstd::string text = \"cpp basics\";\nauto position = text.find(\"basics\");\nif (position != std::string::npos) {\n    std::cout << \"Найдено с позиции \" << position << '\\n';\n}`,breakdown:["find ищет подстроку и возвращает её начальную позицию.","npos означает, что совпадение не найдено.","Проверка должна идти до использования найденного индекса.","Индексы символов действительны от 0 до size()-1."],exercise:"Проверьте, встречается ли в строке заданное слово. Сообщите отдельный результат для пустой строки и отсутствующего слова.",edge:"пустая строка и результат std::string::npos",quiz:{question:"Как понять, что find не нашёл подстроку?",options:["Сравнить результат с std::string::npos","Проверить, равен ли он нулю","Сравнить его с длиной строки"],correct:0,explanation:"std::string::npos — специальное значение, обозначающее отсутствие совпадения."}},
  matrix:{theory:"Двумерный массив можно представлять как таблицу строк и столбцов. Для доступа к элементу нужны два индекса: matrix[row][column]. Обычно внешний цикл перебирает строки, внутренний — столбцы. Проверьте размеры обоих измерений и порядок индексов.",code:`int table[2][3] = {{1, 2, 3}, {4, 5, 6}};\nfor (int row = 0; row < 2; ++row) {\n    for (int column = 0; column < 3; ++column) {\n        std::cout << table[row][column] << ' ';\n    }\n    std::cout << '\\n';\n}`,breakdown:["Первый размер — две строки, второй — три столбца.","Индексы строк принимают 0 и 1.","Индексы столбцов принимают 0, 1 и 2.","Перевод строки после внутреннего цикла завершает строку таблицы."],exercise:"Найдите сумму каждой строки прямоугольной матрицы. Проверьте таблицу 1×1 и таблицу с разным числом строк и столбцов.",edge:"разные размеры и индексы за границами одного измерения",quiz:{question:"Что обозначает table[row][column]?",options:["Элемент на пересечении указанной строки и столбца","Всегда элемент первой строки","Размер всей таблицы"],correct:0,explanation:"Два индекса задают конкретную позицию в строке и столбце."}},
  functions:{theory:"Функция имеет имя, возвращаемый тип, параметры и тело. Её можно вызывать из разных мест программы, чтобы не повторять алгоритм. Сначала сформулируйте одну задачу функции, затем выберите входные данные и результат. Вызов функции передаёт управление её телу.",code:`int sum(int first, int second) {\n    return first + second;\n}\n\nint result = sum(7, 5);\nstd::cout << result << '\\n';`,breakdown:["Перед именем функции указан тип возвращаемого результата.","Параметры first и second — локальные входные значения.","return передаёт сумму вызывающему коду.","Вызов sum(7, 5) передаёт два аргумента и даёт результат 12."],exercise:"Вынесите вычисление площади прямоугольника в функцию. Вызовите её для нескольких пар сторон.",edge:"функция с нулём и с несколькими вызовами",quiz:{question:"Что называют аргументами при вызове sum(7, 5)?",options:["Конкретные значения 7 и 5","Тип возвращаемого значения","Тело функции"],correct:0,explanation:"Аргументы — фактические значения, переданные параметрам при вызове."}},
  parameters:{theory:"Параметры объявляются в круглых скобках и задают, какие значения функция принимает. Тип каждого параметра определяет допустимый вход. Параметры можно комбинировать с возвращаемым значением, чтобы функция оставалась предсказуемой: получила данные, вычислила результат и вернула его.",code:`double average(int first, int second) {\n    return (first + second) / 2.0;\n}\nstd::cout << average(4, 5) << '\\n';`,breakdown:["Функция принимает два int.","Результат имеет тип double.","Деление на 2.0 сохраняет дробную часть при нечётной сумме.","Вызов передаёт аргументы в том же порядке, что параметры."],exercise:"Создайте функцию, которая принимает цену и количество и возвращает стоимость заказа. Проверьте нулевое количество.",edge:"переполнение суммы до преобразования и неверный порядок аргументов",quiz:{question:"Почему в average используется 2.0, а не 2?",options:["Чтобы деление сохранило дробную часть","Чтобы функция приняла только дробные аргументы","Чтобы округлить вниз"],correct:0,explanation:"Дробный литерал делает арифметику дробной и позволяет получить, например, 4.5."}},
  "value-parameters":{theory:"При передаче по значению функция получает собственную копию аргумента. Изменения параметра внутри функции не меняют исходную переменную вызывающего кода. Это безопасно и удобно для небольших значений, но копирование больших объектов может быть затратным.",code:`void increaseCopy(int value) {\n    ++value;\n}\nint score = 10;\nincreaseCopy(score);\nstd::cout << score << '\\n';`,breakdown:["В функцию копируется текущее значение score.","Параметр value изменяется только внутри вызова.","После возврата score остаётся равным 10.","Чтобы вернуть новое значение, используйте return или подходящий параметр-ссылку."],exercise:"Напишите функцию, которая получает число по значению и возвращает его удвоенное значение. Сравните исходную переменную до и после вызова.",edge:"ожидание, что изменение копии поменяет исходную переменную",quiz:{question:"Изменит ли increaseCopy значение переменной score?",options:["Нет, параметр value является копией","Да, копия и исходная переменная всегда связаны","Изменится только тип score"],correct:0,explanation:"Параметр по значению независим от исходной переменной."}},
  "reference-parameters":{theory:"Параметр-ссылка T& обращается к исходному объекту, поэтому изменения внутри функции видны вызывающему коду. const T& позволяет читать объект без копирования и запрещает менять его через эту ссылку. Выбирайте способ передачи по намерению: изменить, только прочитать или скопировать небольшое значение.",code:`void addBonus(int& score) {\n    score += 5;\n}\nint score = 10;\naddBonus(score);\nstd::cout << score << '\\n';`,breakdown:["int& score — ссылка на переменную вызывающего кода.","При вызове копия не создаётся.","score += 5 меняет исходное значение на 15.","Если изменять значение не требуется, рассмотрите const-ссылку."],exercise:"Создайте функцию, которая меняет местами два целых значения через ссылки. Проверьте её с одинаковыми числами.",edge:"передача временного значения в изменяемую ссылку",quiz:{question:"Что произойдёт с переменной вызывающего кода при изменении параметра int&?",options:["Изменится исходная переменная","Изменится только копия","Функция не сможет получить значение"],correct:0,explanation:"Ссылка является другим именем исходного объекта."}},
  overload:{theory:"Перегрузка позволяет объявить несколько функций с одинаковым именем, если различаются типы или количество параметров. Компилятор выбирает подходящий вариант по аргументам. Одного различия в возвращаемом типе недостаточно: сигнатура функции должна отличаться параметрами.",code:`int maximum(int a, int b) { return a > b ? a : b; }\ndouble maximum(double a, double b) { return a > b ? a : b; }\nstd::cout << maximum(3, 7) << ' ' << maximum(2.5, 1.5);`,breakdown:["Обе функции называются maximum.","Первая принимает два int, вторая — два double.","Типы аргументов определяют выбранную версию.","Нельзя перегрузить функции, отличающиеся только типом результата."],exercise:"Перегрузите функцию show для целого числа и строки. Убедитесь, что варианты выбираются без неоднозначности.",edge:"неоднозначный вызов и попытка отличать версии только возвращаемым типом",quiz:{question:"Чем должны отличаться перегруженные функции?",options:["Списком параметров","Только возвращаемым типом","Только именем локальной переменной"],correct:0,explanation:"Перегрузка определяется параметрами, чтобы компилятор мог выбрать нужную функцию."}},
  scope:{theory:"Область видимости определяет, где имя доступно. Переменная, объявленная внутри блока { }, существует только в этом блоке; параметр существует внутри функции. Локальные имена с одинаковым названием могут скрывать внешние, но повторное использование имён часто ухудшает понимание программы.",code:`int value = 10;\nif (value > 0) {\n    int doubled = value * 2;\n    std::cout << doubled << '\\n';\n}\n// doubled здесь уже недоступна`,breakdown:["value объявлена во внешнем блоке и доступна внутри if.","doubled объявлена внутри фигурных скобок if.","После закрывающей скобки имя doubled вне области видимости.","Предпочитайте локальные переменные с кратким временем жизни."],exercise:"Создайте две вложенные области видимости с локальными переменными. Определите, к каким именам можно обратиться в каждой строке.",edge:"обращение после закрывающей скобки и затенение имён",quiz:{question:"Доступна ли переменная, объявленная внутри блока if, после его закрывающей скобки?",options:["Нет, её область видимости закончилась","Да, все локальные переменные доступны до конца программы","Только если значение равно нулю"],correct:0,explanation:"Локальная переменная доступна только внутри блока, где она объявлена."}},
  recursion:{theory:"Рекурсия — вызов функции самой себя для решения уменьшенной версии задачи. Каждая рекурсивная функция должна иметь базовый случай, который останавливает вызовы, и шаг, приближающий аргумент к этому случаю. Без базового случая вызовы продолжатся до переполнения стека.",code:`int factorial(int n) {\n    if (n <= 1) return 1;\n    return n * factorial(n - 1);\n}\nstd::cout << factorial(5) << '\\n';`,breakdown:["Базовый случай n <= 1 возвращает 1 без нового вызова.","Иначе задача уменьшается до factorial(n - 1).","Вызовы раскрываются обратно умножением 5 × 4 × 3 × 2 × 1.","Для факториала нужно определить поведение при отрицательном вводе."],exercise:"Проследите вызовы factorial(4) на бумаге. Затем добавьте проверку допустимого входа и сравните с циклическим вариантом.",edge:"отрицательный вход и отсутствие базового случая",quiz:{question:"Что предотвращает бесконечные рекурсивные вызовы?",options:["Базовый случай, который возвращает результат без рекурсии","Увеличение аргумента без ограничения","Переменная с глобальной областью"],correct:0,explanation:"Базовый случай останавливает цепочку вызовов."}},
  decomposition:{theory:"Разбиение программы на функции и файлы помогает отделить ответственность частей. Функция должна иметь понятное имя и одну основную задачу; данные передаются параметрами, результат возвращается явно. Начинайте с простого интерфейса и только потом извлекайте повторяющиеся или сложные части.",code:`int readNumber() {\n    int value;\n    std::cin >> value;\n    return value;\n}\nint square(int value) {\n    return value * value;\n}`,breakdown:["readNumber отвечает за получение входного значения.","square выполняет отдельное вычисление.","Имя функции описывает действие или результат.","Небольшие функции проще проверять отдельно."],exercise:"Разделите программу калькулятора на функции чтения, вычисления и вывода. Назовите входы и результаты каждой функции.",edge:"функции с несколькими несвязанными обязанностями",quiz:{question:"Зачем разделять программу на небольшие функции?",options:["Чтобы каждая часть имела ясную задачу и её было проще проверять","Чтобы увеличить число глобальных переменных","Чтобы компилятор игнорировал ошибки"],correct:0,explanation:"Разделение обязанностей делает код понятнее, повторно используемым и проще для тестирования."}},
  addresses:{theory:"У каждого объекта во время жизни есть адрес в памяти. Оператор & получает адрес переменной, а указатель хранит этот адрес. Адрес имеет смысл только пока объект существует; адрес локальной переменной нельзя использовать после завершения её функции.",code:`int score = 42;\nint* address = &score;\nstd::cout << \"Адрес сохранён, значение: \" << *address << '\\n';`,breakdown:["&score берёт адрес объекта score.","int* объявляет указатель на int.","*address читает объект по сохранённому адресу.","Указатель не продлевает время жизни объекта."],exercise:"Выведите адрес переменной через указатель и объясните разницу между адресом и значением, которое хранится по этому адресу.",edge:"использование адреса после завершения времени жизни объекта",quiz:{question:"Как получить адрес переменной score?",options:["&score","*score","score&"],correct:0,explanation:"Унарный оператор & возвращает адрес объекта."}},
  references:{theory:"Ссылка — псевдоним уже существующего объекта. Её нужно связать с объектом при объявлении, и позже перенаправить ссылку на другой объект нельзя. В отличие от указателя, ссылка не должна обозначать отсутствие объекта и обычно используется как удобный безопасный способ передать объект функции.",code:`int original = 7;\nint& alias = original;\nalias = 12;\nstd::cout << original << '\\n';`,breakdown:["int& объявляет ссылку на int.","alias сразу связывается с original.","Присваивание через alias меняет original.","Ссылка не является отдельной копией числа."],exercise:"Напишите функцию, получающую строку по const-ссылке и выводящую её длину. Почему здесь не нужна изменяемая ссылка?",edge:"попытка объявить несвязанную ссылку",quiz:{question:"Что лучше всего описывает ссылку int& alias?",options:["Другое имя уже существующего int","Указатель, который может быть nullptr","Независимая копия int"],correct:0,explanation:"Ссылка — псевдоним связанного с ней объекта."}},
  pointers:{theory:"Указатель — переменная, способная хранить адрес объекта или специальное значение nullptr. Инициализируйте указатели сразу и проверяйте их перед использованием. Нулевой указатель не указывает на объект, поэтому разыменование nullptr недопустимо.",code:`int value = 25;\nint* pointer = &value;\nif (pointer != nullptr) {\n    std::cout << *pointer << '\\n';\n}`,breakdown:["int* означает указатель на целое число.","&value сохраняет адрес существующего объекта.","nullptr явно обозначает отсутствие адреса.","Проверка предшествует разыменованию."],exercise:"Напишите функцию, которая получает указатель на число и, если он не nullptr, увеличивает значение на один.",edge:"нулевой указатель перед разыменованием",quiz:{question:"Что означает nullptr?",options:["Указатель не связан с действительным объектом","Указатель ссылается на ноль в массиве","Значение int равно нулю"],correct:0,explanation:"nullptr — специальное значение для указателя, который ни на что не указывает."}},
  dereference:{theory:"Оператор * применённый к указателю читает или изменяет объект по указанному адресу. Эту операцию называют разыменованием. Она допустима только тогда, когда указатель указывает на живой объект подходящего типа; проверьте nullptr и время жизни прежде, чем обращаться к значению.",code:`int count = 3;\nint* pointer = &count;\n*pointer = 9;\nstd::cout << count << '\\n';`,breakdown:["pointer содержит адрес count.","*pointer обозначает сам объект count.","Присваивание через разыменование меняет исходную переменную.","Неверный или устаревший адрес приводит к неопределённому поведению."],exercise:"Измените значение переменной через указатель, затем напишите функцию, проверяющую указатель до разыменования.",edge:"nullptr и висячий указатель",quiz:{question:"Что обозначает выражение *pointer, если pointer указывает на count?",options:["Сам объект count по этому адресу","Адрес переменной pointer","Размер указателя"],correct:0,explanation:"Разыменование обращается к объекту, адрес которого хранится в pointer."}},
  "pointer-arrays":{theory:"Имя обычного массива во многих выражениях преобразуется в указатель на первый элемент. Индексация a[i] связана с арифметикой указателей, но границы массива всё равно нужно соблюдать. Указатель не хранит размер массива, поэтому передавайте длину отдельно или используйте контейнер с size().",code:`int values[] = {10, 20, 30};\nint* first = values;\nstd::cout << *first << ' ' << *(first + 2) << '\\n';`,breakdown:["values указывает на первый элемент в таком контексте.","*first читает первый элемент — 10.","first + 2 обозначает адрес третьего элемента.","Нельзя использовать адрес за пределами массива для чтения значения."],exercise:"Напишите функцию, принимающую указатель на начало массива и его размер, и вычислите сумму элементов.",edge:"нулевой размер и адрес за последним элементом",quiz:{question:"Хранит ли int* самостоятельно длину массива?",options:["Нет, длину нужно передать отдельно","Да, указатель всегда знает число элементов","Только если первый элемент равен нулю"],correct:0,explanation:"Обычный указатель содержит адрес, но не размер массива."}},
  "dynamic-memory":{theory:"Динамическое выделение памяти существует дольше отдельного блока кода и требует корректного управления временем жизни. В современном C++ прямые new/delete обычно избегают: std::vector хранит динамическую коллекцию, а умные указатели автоматически освобождают объект. Понимайте владение памятью, прежде чем работать с низкоуровневым выделением.",code:`#include <memory>\n\nauto value = std::make_unique<int>(42);\nstd::cout << *value << '\\n';`,breakdown:["make_unique создаёт объект и возвращает владеющий умный указатель.","unique_ptr освобождает объект автоматически при выходе из области видимости.","Владение уникально: копировать unique_ptr нельзя.","Для коллекции часто проще использовать vector, чем вручную выделять массив."],exercise:"Создайте динамическую коллекцию чисел через std::vector и сравните с ручным new/delete. Опишите, где возникает риск забыть освобождение памяти.",edge:"ранний выход из функции и несколько ветвей освобождения",quiz:{question:"Почему std::unique_ptr безопаснее ручного new/delete?",options:["Объект освобождается автоматически вместе с владельцем","Он никогда не выделяет память","Он хранит сразу несколько копий"],correct:0,explanation:"RAII связывает время жизни объекта с владельцем и автоматически освобождает ресурс."}},
  "smart-pointers":{theory:"Умные указатели из <memory> выражают владение объектом и автоматически управляют временем его жизни. unique_ptr подходит одному владельцу, shared_ptr — нескольким совместным владельцам и ведёт счёт ссылок, weak_ptr не продлевает жизнь объекта. Не используйте shared_ptr по умолчанию: сначала определите, кому объект принадлежит.",code:`#include <memory>\n\nauto owner = std::make_unique<int>(17);\nstd::cout << *owner << '\\n';`,breakdown:["unique_ptr представляет единственное владение.","make_unique безопасно создаёт объект и связывает его с владельцем.","При выходе owner из области видимости ресурс освобождается.","Передачу владения можно выполнить перемещением, а не копированием."],exercise:"Определите, кто должен владеть объектом в небольшой программе: единственный владелец или несколько. Обоснуйте выбор unique_ptr или shared_ptr.",edge:"цикл совместного владения и ненужное разделение владения",quiz:{question:"Какой умный указатель выражает единственного владельца?",options:["std::unique_ptr","std::shared_ptr","std::weak_ptr"],correct:0,explanation:"unique_ptr гарантирует уникальное владение объектом."}},
  classes:{theory:"Класс объявляет пользовательский тип, объединяющий состояние и поведение. struct и class отличаются уровнем доступа по умолчанию: у struct члены публичные, у class — приватные. Экземпляр класса называется объектом; каждый объект хранит собственное состояние.",code:`class Counter {\npublic:\n    int value = 0;\n};\nCounter first;\nfirst.value = 3;`,breakdown:["class Counter объявляет новый тип.","public открывает перечисленные члены для пользователя класса.","first — конкретный объект этого типа.","Поля объекта доступны через точку."],exercise:"Создайте тип Book с названием и автором, затем создайте два объекта и выведите их поля.",edge:"неверный уровень доступа и смешение класса с объектом",quiz:{question:"Что такое first в примере?",options:["Объект класса Counter","Имя класса","Конструктор"],correct:0,explanation:"first — экземпляр, созданный на основе типа Counter."}},
  methods:{theory:"Метод — функция, объявленная внутри класса и работающая с его объектом. Метод может читать или менять поля; const после списка параметров обещает, что метод не изменяет состояние объекта. Разделяйте команды, меняющие состояние, и запросы, возвращающие информацию.",code:`class Counter {\npublic:\n    void increment() { ++value; }\n    int get() const { return value; }\nprivate:\n    int value = 0;\n};`,breakdown:["increment изменяет поле value.","get возвращает текущее значение и отмечен const.","private прячет поле от прямого изменения извне.","Методы задают понятные операции над объектом."],exercise:"Добавьте в класс Student метод, возвращающий средний балл, и метод, обновляющий оценку. Разделите запрос и изменение состояния.",edge:"вызов изменяющего метода через const-объект",quiz:{question:"Что обещает const у метода get() const?",options:["Метод не изменяет состояние объекта","Метод возвращает константное число","Объект уничтожится после вызова"],correct:0,explanation:"const после параметров запрещает методу менять обычные поля объекта."}},
  encapsulation:{theory:"Инкапсуляция скрывает внутреннее состояние и предоставляет контролируемый интерфейс. Поля обычно делают private, а публичные методы проверяют допустимость изменений. Это не просто запрет доступа: класс отвечает за сохранение собственных правил и не позволяет объекту оказаться в некорректном состоянии.",code:`class Age {\npublic:\n    bool set(int value) {\n        if (value < 0) return false;\n        years = value;\n        return true;\n    }\n    int get() const { return years; }\nprivate:\n    int years = 0;\n};`,breakdown:["Поле years скрыто в private.","set проверяет вход до изменения объекта.","Некорректное значение отклоняется без повреждения состояния.","get даёт безопасный доступ только для чтения."],exercise:"Сделайте класс BankAccount с приватным балансом. Реализуйте пополнение и снятие, не позволяя получить отрицательный баланс.",edge:"отрицательные значения и переполнение при изменении состояния",quiz:{question:"Для чего поле класса обычно делают private?",options:["Чтобы изменения проходили через проверяемый интерфейс","Чтобы к полю не могла обратиться даже функция класса","Чтобы поле нельзя было инициализировать"],correct:0,explanation:"Инкапсуляция позволяет контролировать изменения и сохранять инварианты объекта."}},
  constructors:{theory:"Конструктор вызывается при создании объекта и задаёт его начальное состояние. Его имя совпадает с именем класса, а возвращаемого типа у него нет. Инициализируйте поля в списке инициализации: это особенно важно для ссылок, констант и членов без конструктора по умолчанию.",code:`class Point {\npublic:\n    Point(int xValue, int yValue) : x(xValue), y(yValue) {}\n    int x;\n    int y;\n};\nPoint start{2, 5};`,breakdown:["Point — имя конструктора.","Параметры передают координаты нового объекта.","Список после двоеточия сразу инициализирует поля.","start создаётся с координатами (2, 5)."],exercise:"Добавьте конструктор класса Book, который принимает название и год. Решите, какие значения считать допустимыми.",edge:"неинициализированные поля и некорректные входные аргументы",quiz:{question:"Когда вызывается конструктор?",options:["При создании объекта","При каждом чтении поля","Только при завершении программы"],correct:0,explanation:"Конструктор подготавливает начальное состояние нового объекта."}},
  composition:{theory:"Композиция означает, что объект содержит другие объекты как свои части. Она помогает строить сложную систему из небольших типов с ясной ответственностью. Если жизненный цикл части принадлежит целому, её удобно хранить как обычное поле; не добавляйте наследование только ради повторного использования кода.",code:`struct Battery {\n    int percent = 100;\n};\nstruct Phone {\n    Battery battery;\n    void show() const { std::cout << battery.percent << '%'; }\n};`,breakdown:["Battery описывает отдельную часть состояния.","Phone содержит объект Battery как поле.","Доступ к части выполняется через phone.battery.","Композиция делает связь «содержит» явной."],exercise:"Смоделируйте компьютер, который содержит процессор и объём памяти. Создайте два объекта и выведите параметры каждого.",edge:"неясное владение и хранение части, срок жизни которой короче владельца",quiz:{question:"Какую связь описывает композиция?",options:["Один объект содержит другой как часть","Два типа обязаны быть одинаковыми","Один метод вызывает компилятор"],correct:0,explanation:"Композиция моделирует отношение «содержит» между объектами."}},
  inheritance:{theory:"Наследование выражает отношение «является разновидностью» и позволяет производному классу расширить или уточнить базовый. Оно связывает типы тесно, поэтому используйте его, когда подстановка производного объекта вместо базового действительно имеет смысл. Для отношения «содержит» лучше подходит композиция.",code:`class Shape {\npublic:\n    double x = 0;\n};\nclass Circle : public Shape {\npublic:\n    double radius = 1;\n};`,breakdown:["Circle публично наследуется от Shape.","Объект Circle получает доступную часть интерфейса базового класса.","radius добавляет собственное состояние круга.","Публичное наследование должно сохранять ожидания интерфейса Shape."],exercise:"Определите, подходят ли отношения «Круг является Фигурой» и «Машина содержит Двигатель» для наследования. Объясните выбор.",edge:"использование наследования для связи «содержит»",quiz:{question:"Какое отношение лучше всего описывает публичное наследование?",options:["«Является разновидностью» базового типа","«Содержит» другой объект","«Временно использует» файл"],correct:0,explanation:"Публичное наследование моделирует подтип, который может выступать вместо базового."}},
  polymorphism:{theory:"Виртуальные методы позволяют вызывать подходящую реализацию через указатель или ссылку на базовый класс. Для полиморфного интерфейса базовый класс обычно имеет виртуальный метод, а переопределение отмечают override. Виртуальный деструктор важен, когда объект производного типа удаляется через указатель на базовый.",code:`class Shape {\npublic:\n    virtual double area() const = 0;\n    virtual ~Shape() = default;\n};`,breakdown:["virtual разрешает динамический выбор реализации метода.","= 0 делает метод чисто виртуальным и класс абстрактным.","override в производном классе проверяет корректность переопределения.","Виртуальный деструктор обеспечивает корректное уничтожение через базовый тип."],exercise:"Создайте базовый интерфейс Shape и два класса с собственным вычислением площади. Вызовите метод через ссылку на базовый тип.",edge:"отсутствие виртуального деструктора при удалении через базовый указатель",quiz:{question:"Для чего нужен virtual в базовом методе?",options:["Чтобы вызов через базовый интерфейс выбрал переопределение объекта","Чтобы метод нельзя было вызывать","Чтобы компилятор создал новый класс автоматически"],correct:0,explanation:"Виртуальная диспетчеризация выбирает реализацию по фактическому типу объекта."}},
  "operator-overload":{theory:"Перегрузка оператора позволяет определить естественное поведение операции для собственного типа. Перегружайте только те операторы, смысл которых понятен пользователю класса; оператор должен вести себя ожидаемо и не скрывать неожиданные побочные эффекты. Часть операторов должна быть свободной функцией, часть — методом.",code:`struct Point {\n    int x;\n    int y;\n};\nPoint operator+(Point a, Point b) {\n    return {a.x + b.x, a.y + b.y};\n}`,breakdown:["Функция operator+ определяет сложение двух Point.","Возвращается новый объект, исходные точки не меняются.","Суммируются соответствующие координаты.","Поведение соответствует привычному смыслу сложения векторов."],exercise:"Перегрузите operator+ для дроби или точки. Проверьте сложение с нулевым объектом и объясните ожидаемое поведение.",edge:"неожиданные побочные эффекты и неоднозначный смысл операции",quiz:{question:"Какой принцип важен при перегрузке оператора?",options:["Поведение должно быть ожидаемым и соответствовать смыслу операции","Оператор должен всегда менять оба операнда","Можно переопределить любой синтаксис без ограничений"],correct:0,explanation:"Перегрузка должна делать код естественным, а не менять привычный смысл оператора."}},
  exceptions:{theory:"Исключения сообщают о ситуации, при которой функция не может выполнить обычный контракт. throw передаёт исключение, try содержит потенциально опасный вызов, catch обрабатывает подходящий тип. Не используйте исключения вместо обычной проверки ожидаемых вариантов, например выбора пункта меню.",code:`try {\n    int value = std::stoi(\"42\");\n    std::cout << value << '\\n';\n} catch (const std::invalid_argument& error) {\n    std::cout << \"Неверное число\\n\";\n}`,breakdown:["std::stoi преобразует строку в целое число.","Некорректный формат может вызвать std::invalid_argument.","catch перехватывает исключение подходящего типа.","Обработка должна сообщить об ошибке или восстановить корректное состояние."],exercise:"Обработайте преобразование пользовательской строки в число и сообщите понятную ошибку, если в строке не число.",edge:"неподходящий тип исключения и пустая строка",quiz:{question:"Какой блок обрабатывает исключение, возникшее в try?",options:["catch","finally","default"],correct:0,explanation:"catch принимает и обрабатывает исключения указанного типа."}},
  "file-streams":{theory:"Заголовок <fstream> содержит ifstream для чтения и ofstream для записи. Поток связывается с файлом при создании или открытии; после этого операции >>, << и getline работают привычным образом. Операционная система может запретить доступ или не найти путь, поэтому состояние потока нужно проверять.",code:`#include <fstream>\n\nstd::ofstream output(\"notes.txt\");\nif (output) output << \"Первый файл\\n\";`,breakdown:["ofstream открывает файл для записи.","Если файла нет, он обычно создаётся; существующее содержимое может быть перезаписано.","Проверка output показывает, удалось ли открыть поток.","Выбирайте режим добавления, если старые данные нужно сохранить."],exercise:"Создайте файл notes.txt и запишите в него две строки. Проверьте результат после запуска программы.",edge:"существующий файл и недоступный путь",quiz:{question:"Какой поток предназначен для записи в файл?",options:["std::ofstream","std::ifstream","std::cin"],correct:0,explanation:"ofstream — файловый поток вывода."}},
  "read-files":{theory:"Для чтения текстового файла откройте ifstream и проверьте успешность открытия. std::getline читает данные построчно, а оператор >> разбивает ввод по пробелам. Цикл while (std::getline(file, line)) корректно завершится на конце файла и позволяет обработать каждую строку.",code:`#include <fstream>\n#include <string>\n\nstd::ifstream input(\"notes.txt\");\nstd::string line;\nwhile (std::getline(input, line)) {\n    std::cout << line << '\\n';\n}`,breakdown:["ifstream открывает файл для чтения.","getline читает очередную строку и возвращает состояние потока.","Цикл заканчивается, когда достигнут конец файла или произошла ошибка.","Строка может быть пустой; это не то же самое, что конец файла."],exercise:"Прочитайте файл построчно и посчитайте число строк. Проверьте пустой файл и файл с пустыми строками.",edge:"пустой файл и последняя строка без перевода строки",quiz:{question:"Почему читают файл через while (std::getline(file, line))?",options:["Условие одновременно читает строку и проверяет успех операции","Так файл читается только один раз","Так автоматически пропускаются все пустые строки"],correct:0,explanation:"getline возвращает состояние потока, поэтому цикл заканчивается при конце файла или ошибке."}},
  "write-files":{theory:"Запись в файл выполняется потоковым оператором <<. Режим по умолчанию для ofstream может очистить существующий файл; std::ios::app добавляет данные в конец. Сохраняйте данные в устойчивом формате: разделитель полей и порядок значений должны быть понятны при следующем чтении.",code:`#include <fstream>\n\nstd::ofstream log(\"history.txt\", std::ios::app);\nif (log) log << \"Урок завершён\\n\";`,breakdown:["std::ios::app открывает файл в режиме добавления.","Новая запись попадёт после предыдущих данных.","Каждая запись завершается переводом строки.","Проверка потока позволяет не считать неудачную запись успешной."],exercise:"Сохраняйте в файл название и оценку курса в одной строке. Запустите программу дважды и убедитесь, что записи добавились, а не затёрли друг друга.",edge:"перезапись файла вместо добавления и специальные символы-разделители",quiz:{question:"Как открыть ofstream, чтобы добавлять данные в конец?",options:["std::ios::app","std::ios::trunc","std::ios::binary"],correct:0,explanation:"Режим app открывает файл для добавления в конец."}},
  "file-errors":{theory:"Ошибки файловой операции могут возникнуть и при открытии, и во время чтения или записи. Проверяйте поток после важных операций и сообщайте пользователю понятную причину. Различайте отсутствие файла, отказ доступа и неверный формат содержимого; не продолжайте работу с невалидными данными.",code:`std::ifstream input(\"scores.txt\");\nif (!input.is_open()) {\n    std::cerr << \"Не удалось открыть scores.txt\\n\";\n    return 1;\n}`,breakdown:["is_open проверяет, связан ли поток с открытым файлом.","std::cerr предназначен для диагностических сообщений.","return 1 сообщает о неуспешном завершении программы.","При частичной ошибке чтения проверьте состояние потока и уже полученные данные."],exercise:"Сделайте программу, которая показывает понятное сообщение при отсутствующем файле и корректно завершает работу.",edge:"отсутствующий файл, права доступа и повреждённая строка",quiz:{question:"Что следует сделать, если файл не удалось открыть?",options:["Явно сообщить об ошибке и не читать невалидный поток","Продолжить чтение как будто файл открыт","Создать фиктивные данные без предупреждения"],correct:0,explanation:"Явная обработка предотвращает некорректные результаты и помогает понять причину сбоя."}},
  "project-planning":{theory:"Перед итоговым проектом опишите задачу, пользователя и сценарии работы. Разбейте функции на минимальные этапы: ввод данных, обработка, сохранение и вывод. Для каждого этапа определите вход, результат и ошибки; затем соберите небольшой рабочий вариант и улучшайте его итерациями.",code:`// Минимальный план консольного приложения\n// 1. Прочитать команду пользователя\n// 2. Выполнить одну операцию\n// 3. Показать результат или сообщение об ошибке\n// 4. Повторять до команды выхода`,breakdown:["Пункты плана соответствуют отдельным обязанностям.","Начинайте с рабочего минимального сценария, а не со всех функций сразу.","Каждый этап можно проверить самостоятельно.","Сценарий выхода и неверный ввод входят в требования."],exercise:"Составьте план консольной библиотеки: добавление книги, поиск, список и выход. Для каждой команды опишите данные и возможные ошибки.",edge:"неверная команда и пустая база при поиске",quiz:{question:"Что полезнее сделать до написания итогового проекта?",options:["Определить сценарии, данные и этапы реализации","Сразу писать весь код одним блоком","Сначала добавлять декоративное форматирование"],correct:0,explanation:"План снижает сложность и помогает проверять проект небольшими частями."}},
  modules:{theory:"Заголовочный файл обычно содержит объявления, которыми пользуются другие части программы; файл .cpp содержит определения. Включайте собственный заголовок через кавычки, а библиотечный — через угловые скобки. Заголовки должны защищаться от повторного включения, например директивой #pragma once.",code:`// math_utils.h\n#pragma once\nint square(int value);\n\n// math_utils.cpp\nint square(int value) {\n    return value * value;\n}`,breakdown:["Заголовок объявляет сигнатуру функции.","Файл реализации содержит тело функции.","Другие файлы могут включить заголовок и вызвать функцию.","Разделение ускоряет понимание и поддерживает независимую проверку модулей."],exercise:"Разделите функцию вычисления площади на заголовок и исходный файл. Подключите заголовок из main.cpp.",edge:"несовпадающие объявления и определения и повторное включение заголовка",quiz:{question:"Что обычно размещают в собственном .h-файле?",options:["Объявления, нужные другим исходным файлам","Только готовый исполняемый файл","Все пользовательские данные во время запуска"],correct:0,explanation:"Заголовок сообщает другим единицам трансляции интерфейс модуля."}},
  "project-design":{theory:"Проектирование определяет модель данных, ответственность компонентов и формат хранения до реализации деталей. Для консольного приложения можно сначала нарисовать меню и описать структуру записи, затем определить отдельные операции над этой записью. Хороший интерфейс делает допустимый сценарий очевидным.",code:`struct Book {\n    std::string title;\n    std::string author;\n    int year;\n};\n// Отдельные операции: addBook, findBook, printBooks`,breakdown:["Book описывает одну запись предметной области.","Поля должны содержать минимальный нужный набор данных.","Операции над коллекцией выносятся в функции или отдельные классы.","Формат файла следует спроектировать так, чтобы его можно было прочитать обратно."],exercise:"Спроектируйте модель данных и меню приложения учёта студентов. Укажите поля, команды и поведение для пустого списка.",edge:"дубликаты записей, пустые поля и несовместимый формат файла",quiz:{question:"Что полезно определить до реализации системы управления библиотекой?",options:["Модель книги и набор пользовательских операций","Цвета редактора кода","Количество пробелов в каждой строке"],correct:0,explanation:"Модель данных и сценарии задают основу, на которой строится реализация."}},
  "project-implementation":{theory:"Реализуйте проект по вертикальному срезу: сначала небольшой сценарий от ввода до результата, затем добавляйте функции. Проверяйте каждый этап на нормальных, граничных и ошибочных данных. После добавления сохранения проверяйте цикл «записать — перезапустить — прочитать» и не скрывайте ошибки файла.",code:`while (running) {\n    printMenu();\n    int command;\n    if (!(std::cin >> command)) break;\n    switch (command) {\n        case 1: addRecord(); break;\n        case 2: showRecords(); break;\n        case 0: running = false; break;\n        default: std::cout << \"Неизвестная команда\\n\";\n    }\n}`,breakdown:["Цикл удерживает меню активным до команды выхода.","Ввод проверяется до использования команды.","switch разделяет сценарии по командам.","default обрабатывает неизвестный выбор; функции делают меню читаемым."],exercise:"Реализуйте минимальную систему учёта студентов: добавление, список и выход. Затем добавьте сохранение в файл и протестируйте перезапуск.",edge:"неверная команда, пустой список, повреждённый ввод и перезапуск",quiz:{question:"Какой набор тестов лучше проверить перед сдачей проекта?",options:["Обычный сценарий, границы и ошибочный ввод","Только один заранее подготовленный запуск","Только успешную компиляцию"],correct:0,explanation:"Корректность включает не только компиляцию, но и поведение на разных видах входа."}}
};

const INTRO_THEORY_EXPANSIONS = [
  "Исходный файл содержит инструкции для компилятора, но сам по себе обычно не является готовой программой. После успешной сборки появляется исполняемый файл; именно его запускает операционная система. Поэтому полезно отдельно проверять текст, результат сборки и поведение уже запущенной программы.",
  "Компилятор — часть набора инструментов, а редактор — место, где создают исходный код. IDE может объединить их, но для диагностики важно понимать, какой этап не сработал: файл не сохранился, компилятор не найден, сборка завершилась ошибкой или приложение запущено не из той папки.",
  "В C++ фигурные скобки задают границы блоков, а отступы помогают человеку увидеть эту структуру. Компилятор не использует пробелы для определения вложенности, поэтому аккуратное форматирование не заменяет скобки. Если сообщение об ошибке указывает на строку ниже проблемы, проверьте ближайшие незакрытые скобки и пропущенные точки с запятой.",
  "Потоки cin и cout работают с последовательностью значений, а не с отдельными экранными полями. Оператор >> пропускает пробелы перед следующим значением; getline, напротив, читает остаток строки целиком. Смешивая их, помните, что после числового ввода в потоке может остаться символ перевода строки.",
  "Проверка программы состоит из нескольких вопросов: удалось ли скомпилировать код, завершился ли запуск без сбоя и соответствует ли ответ условию. Один успешный пример не доказывает правильность для всех входов. Меняйте по одной детали, повторяйте тест и используйте маленькие входные данные, чтобы легче находить источник ошибки."
];

const TOPIC_THEORY_EXPANSIONS = {
  variables:"Объявление создаёт имя с определённым типом, а присваивание позднее меняет уже существующее значение. Переменная доступна только в своей области видимости; локальная переменная обычно существует лишь пока выполняется содержащий её блок. Давайте именам смысл и задавайте начальное значение сразу.",
  "integer-types":"Выбирайте целый тип по диапазону из условия, а не по тому, какой тип кажется привычным. Важно учитывать не только исходные числа, но и промежуточный результат: умножение двух int может переполниться ещё до сохранения в более широкий тип. Суффикс литерала и приведение типа должны соответствовать выбранному диапазону.",
  "floating-bool":"Дробные числа хранятся с ограниченной точностью, поэтому вычисления могут дать небольшое отличие от ожидаемой десятичной записи. Для проверки близости сравнивают модуль разности с допустимой погрешностью. Логическое выражение удобно сохранять в bool, чтобы дать условию понятное имя и использовать его повторно.",
  strings:"Строка может менять длину во время работы программы, а её символы доступны по индексам от нуля до size()-1. Перед обращением по индексу проверяйте размер: пустая строка не содержит элемента с индексом 0. Для склейки текста используйте +, а для чтения целой строки — getline.",
  constants:"const запрещает менять объект через это имя после инициализации и документирует намерение программы. Константы полезны для настроек и значений, которые не должны случайно измениться. Если значение известно на этапе компиляции, можно применить constexpr; обычный const подходит и для значения, вычисленного при запуске.",
  casts:"Явное преобразование показывает читателю, где меняется тип и может теряться точность. Предпочитайте понятный static_cast, а не старые C-приведения. Преобразование нужно выполнить до операции, если оно влияет на вычисление: перевод уже усечённого результата целочисленного деления в double дробную часть не восстановит.",
  input:"После чтения проверяйте состояние cin: пользователь может ввести буквы вместо числа или закончить ввод раньше времени. Если поток перешёл в ошибочное состояние, последующие чтения не исправят проблему автоматически. В учебной программе можно сообщить об ошибке и завершить работу; интерактивное приложение должно очистить состояние и запросить ввод заново.",
  formatting:"Формат вывода влияет на читаемость, но не на само значение переменной. Заголовок <iomanip> предоставляет, например, fixed и setprecision для отображения дробной части. Форматируйте числа только там, где это требуется условием, и добавляйте подписи, чтобы результат был понятен без догадок.",
  arithmetic:"Операции выполняются над значениями их типов, поэтому тип результата может отличаться от ожидаемого. Например, деление целых чисел отбрасывает дробную часть. Для вычислений с потенциально большими результатами проверьте диапазон, а для дробного деления убедитесь, что хотя бы один операнд имеет дробный тип.",
  modulo:"Остаток полезен для проверки кратности и периодических шаблонов: n % 2 показывает чётность целого n. Делитель должен быть ненулевым; отрицательные значения требуют внимательного отношения к знаку остатка. Если условие говорит о циклическом индексе, отдельно проверьте переход через последний элемент.",
  comparison:"Сравнение создаёт логическое значение, а не изменяет сравниваемые переменные. Операторы <, <=, > и >= различаются включением границы, поэтому перепишите условие словами и проверьте значение ровно на пороге. Для дробных результатов предпочтительнее проверка допустимой погрешности, а не точного равенства.",
  logic:"Операторы && и || используют короткое замыкание: правая часть может не вычисляться, если результат уже известен. Это позволяет безопасно проверять предусловие перед рискованной операцией, например размер перед доступом к элементу. Скобки вокруг составных условий делают намерение ясным и уменьшают ошибки при чтении.",
  precedence:"Приоритет операторов определяет группировку выражения, но не всегда совпадает с тем, как человек ожидает прочитать длинную формулу. Скобки явно показывают порядок и защищают от случайного изменения смысла при правке. Если выражение трудно проверить глазами, разбейте его на промежуточные переменные с понятными именами.",
  compound:"Составное присваивание вроде total += value эквивалентно обновлению total с использованием его прежнего значения. Оно удобно для накопителей, но левую часть всё равно нужно заранее инициализировать. Не смешивайте несколько изменений в одной строке, если от этого становится непонятен порядок вычисления.",
  increment:"Префиксный ++value сначала увеличивает значение, постфиксный value++ возвращает прежнее значение, а затем увеличивает его. Если старое значение не нужно, обычно выбирают префиксную форму. Не изменяйте одну переменную несколько раз в сложном выражении: явный отдельный шаг легче отлаживать.",
  if:"Условие if должно выражать один проверяемый вопрос и давать true или false. Фигурные скобки рекомендуется ставить даже для одной команды: тогда добавление новой строки не изменит неожиданно структуру ветки. Проверьте и истинный, и ложный путь, а также значения непосредственно рядом с порогом.",
  branching:"Ветвление описывает альтернативные сценарии программы. Сначала определите, какие случаи взаимоисключающие, а какие могут встречаться вместе; затем выбирайте if/else или несколько независимых if. Каждая ветка должна либо обработать свой вариант, либо явно передать выполнение дальше.",
  "else-if":"Цепочка else if проверяется сверху вниз, и после первой истинной ветки остальные уже не рассматриваются. Поэтому сначала размещайте более узкие или высокие пороги, а затем общие условия. Если порядок поменять, широкое условие может перехватить значения, предназначенные для следующей ветки.",
  ternary:"Тернарный оператор является выражением: обе альтернативы должны быть совместимы по типу, а результат можно сохранить или передать дальше. Он уместен для короткого выбора одного значения. Если варианты содержат несколько действий или вложенные условия, обычный if/else будет значительно понятнее.",
  switch:"switch сравнивает одно целочисленное или перечислимое значение с вариантами case. Оператор break предотвращает переход к следующему case; пропустить его стоит только намеренно. Для диапазонов, строковых условий и сложных логических выражений используйте if/else, а default оставляйте для необработанного выбора.",
  boundaries:"Граничные значения — это точки, где условие меняет результат: минимум, максимум, ноль или граница диапазона. Для проверки достаточно взять значения непосредственно ниже, ровно на границе и непосредственно выше неё. Такой тест быстро выявляет путаницу между < и <= и ошибки в диапазонах.",
  loops:"Перед циклом определите, что меняется на каждой итерации и при каком условии повторение закончится. Полезно мысленно проверить первые несколько шагов и состояние после последнего шага. Если условие зависит от переменной, убедитесь, что тело цикла действительно меняет эту переменную в сторону завершения.",
  for:"Цикл for объединяет начало, условие и шаг в одной строке, поэтому подходит для счётчика и известного диапазона. Условие проверяется до выполнения тела, а шаг — после него. При счёте от нуля до n-1 часто удобно использовать i < n; не смешивайте это с включительной границей i <= n.",
  while:"while сначала проверяет условие, поэтому тело может не выполниться ни разу. Это удобно, когда количество повторений заранее неизвестно: цикл продолжается, пока доступны данные или пока пользователь не выбрал выход. Обновляйте состояние внутри тела и продумайте, что делать при неверном вводе.",
  accumulators:"Накопитель хранит промежуточный результат, например сумму, количество или произведение. Начальное значение зависит от операции: сумма начинается с 0, произведение — с 1. После цикла проверьте пустой набор данных, потому что результат и деление на количество элементов требуют отдельной обработки.",
  "nested-loops":"Во вложенных циклах каждая итерация внешнего запускает полный проход внутреннего цикла. Поэтому число операций часто равно произведению размеров, например n умножить на m. Перед добавлением вложенности убедитесь, что задача действительно требует перебрать все пары или ячейки таблицы.",
  "break-continue":"break завершает ближайший цикл, а continue пропускает остаток текущей итерации и переходит к следующей. Эти операторы полезны для раннего выхода или пропуска неподходящих данных, но несколько скрытых выходов усложняют чтение. Описывайте условие выхода явно и проверяйте, не обходится ли обязательное обновление счётчика.",
  "loop-errors":"Ошибка на единицу обычно возникает из-за несогласованности начала индекса, условия и размера диапазона. Для контейнера размера n допустимые индексы идут от 0 до n-1, значит цикл часто имеет условие i < n. Проверьте пустой диапазон и самый последний элемент отдельно.",
  tables:"Таблица умножения строится как двумерный перебор: один счётчик задаёт строку, другой — столбец. Формулу вычисляют из текущих значений счётчиков, а форматирование определяет, насколько ровно выглядят столбцы. Сначала проверьте один ряд и одну колонку, затем полный диапазон.",
  arrays:"Обычный массив имеет фиксированную длину, заданную при создании, и хранит элементы одного типа подряд. Индексация начинается с нуля, а язык не проверяет границы обычного массива автоматически. Для фиксированной длины в современном C++ часто выбирают std::array; для меняющегося размера — std::vector.",
  traversal:"Обход проходит по каждому элементу ровно один раз, обычно от начала к концу. Для подсчёта или суммы подходит цикл for по диапазону; если нужен индекс, используйте его явно и сравнивайте с размером коллекции. Не меняйте размер контейнера во время такого обхода без ясного плана.",
  "min-max":"Для поиска минимума или максимума нужно задать начальное значение из первого элемента, а затем сравнить с остальными. Нельзя обращаться к первому элементу пустого набора, поэтому сначала проверьте, что элементы существуют. Инициализация нулём подходит не для всех данных, например для массива отрицательных чисел.",
  vector:"std::vector управляет своей памятью и хранит актуальный размер в size(). push_back добавляет элемент в конец, а индексный доступ требует соблюдения границ. Если заранее известно число элементов, reserve может уменьшить повторные выделения памяти, но он не меняет размер и не создаёт элементы.",
  "text-processing":"Обработка текста часто состоит из последовательных шагов: чтение строки, поиск или подсчёт символов и формирование результата. До индексации проверьте длину; пробелы и пустая строка — полноценные входные случаи. Для преобразования символов учитывайте, что регистр и правила букв могут зависеть от локали.",
  matrix:"Матрицу удобно представлять как вектор строк или фиксированный массив, где первый индекс выбирает строку, а второй — столбец. Вложенный обход должен использовать соответствующий размер для каждой координаты. Проговорите выбранный порядок индексов, чтобы не перепутать число строк и столбцов.",
  functions:"Сигнатура функции описывает её контракт: имя, параметры и тип результата. Перед вызовом компилятор должен знать объявление функции; определение содержит исполняемое тело. Хорошая функция делает одну понятную задачу, а её имя и тип результата помогают вызывающему коду понимать, что произойдёт.",
  parameters:"Параметры — локальные имена для данных, переданных при вызове; аргументы — конкретные значения в месте вызова. Порядок и типы должны совпасть с объявлением функции. Чем меньше скрытого состояния использует функция, тем легче её проверить отдельно и повторно применить.",
  "value-parameters":"Передача по значению создаёт параметр-копию: изменения внутри функции не меняют исходную переменную вызывающего кода. Это безопасно и удобно для небольших типов вроде int. Копирование крупного объекта может быть затратным, поэтому для чтения таких объектов применяют константную ссылку.",
  "reference-parameters":"Ссылка-параметр позволяет функции обратиться к исходному объекту, поэтому изменение параметра изменяет данные вызывающего кода. Используйте const T& для чтения крупного объекта без копии и T& для намеренного изменения. Сам контракт функции должен ясно показывать, будет ли исходное значение изменено.",
  overload:"Перегрузка группирует функции с одним именем, если они решают одну задачу для разных типов или числа параметров. Компилятор выбирает вариант по аргументам; возвращаемый тип сам по себе не различает перегрузки. Слишком похожие варианты могут вызвать неоднозначность, поэтому интерфейсы стоит проектировать явно.",
  scope:"Область видимости определяет, где доступно имя переменной или функции. Локальные имена помогают ограничить состояние необходимым блоком, а одинаковые имена во вложенной области могут скрывать внешние. Предпочитайте короткую область жизни и избегайте глобального изменяемого состояния без необходимости.",
  recursion:"Рекурсивная функция решает задачу через вызов самой себя для меньшего подслучая. Базовый случай останавливает цепочку вызовов, а рекурсивный шаг должен приближать вход к этому случаю. Проверьте, что каждый допустимый путь в итоге достигает базы; иначе вызовы продолжатся до переполнения стека.",
  decomposition:"Декомпозиция делит большую задачу на функции с чёткими обязанностями и небольшими интерфейсами. Начните с данных, которые нужны каждой части, и результатов, которые она должна вернуть. Такой подход позволяет тестировать шаги отдельно и менять реализацию одной части, не переписывая всё приложение.",
  addresses:"Адрес указывает на место объекта в памяти, но не заменяет сам объект и не должен использоваться после окончания его времени жизни. Оператор & получает адрес существующей переменной. Формат адреса зависит от среды, поэтому для логики программы сравнивайте объекты и значения, а не печатное представление адреса.",
  references:"Ссылка должна быть привязана к существующему объекту при создании и обычно не может быть переназначена на другой объект. Она удобна как параметр, когда функция работает с исходным значением, но не должна сохраняться дольше самого объекта. Для необязательного объекта чаще подходит указатель или специальный тип.",
  pointers:"Указатель хранит адрес либо специальное значение nullptr, обозначающее отсутствие объекта. Перед использованием проверьте, что он не пустой и что объект ещё существует. Предпочитайте автоматическое управление временем жизни и стандартные контейнеры, когда задача не требует прямой работы с адресами.",
  dereference:"Разыменование (*pointer) обращается к объекту по адресу; оно допустимо лишь для действительного указателя на живой объект. Нулевой, неинициализированный или устаревший указатель разыменовывать нельзя. Если указатель необязателен, явно обработайте nullptr до чтения или изменения объекта.",
  "pointer-arrays":"Массивы тесно связаны с указателями в некоторых выражениях, но указатель сам по себе не хранит размер массива. Передавайте размер отдельно или выбирайте контейнер, который знает собственный размер. Арифметика указателей допустима только внутри того же массива и в пределах его границ.",
  "dynamic-memory":"Динамическое выделение памяти вручную требует точно согласовать выделение и освобождение, что легко приводит к утечкам или обращению к освобождённому объекту. Для коллекций используйте vector, а для одиночных объектов — умные указатели. Владение ресурсом должно быть очевидным и освобождаться автоматически.",
  "smart-pointers":"std::unique_ptr выражает единоличное владение и передаёт его через move; std::shared_ptr применяют, когда владельцев действительно несколько. Не создавайте shared_ptr только ради удобства: циклические ссылки мешают освобождению памяти. Слабая ссылка weak_ptr помогает наблюдать за общим объектом без продления его жизни.",
  classes:"Класс задаёт тип, объединяющий состояние объекта и операции над ним. Объявление класса описывает структуру, а объект хранит конкретные значения. Начинайте с понятного публичного интерфейса и минимального набора полей, затем определите, какие состояния объекта должны оставаться допустимыми.",
  methods:"Метод — функция, принадлежащая типу и обычно работающая с состоянием конкретного объекта. Вызов object.method() делает связь операции с объектом явной. Метод const обещает не изменять наблюдаемое состояние; используйте его для операций чтения, чтобы интерфейс точнее отражал поведение.",
  encapsulation:"Инкапсуляция защищает внутреннее состояние от произвольных изменений и позволяет проверять условия в одном месте. Поля обычно делают закрытыми, а публичные методы предоставляют допустимые действия. Так объект может поддерживать инвариант — правило, которое должно оставаться истинным после каждой операции.",
  constructors:"Конструктор задаёт начальное состояние объекта и вызывается при его создании. Список инициализации предпочтительнее присваивания полям уже внутри тела, особенно для константных полей и ссылок. Не допускайте создания объекта в частично корректном состоянии: проверяйте входные параметры на границе.",
  composition:"Композиция строит объект из других объектов и хорошо подходит для отношений «содержит» или «использует». Например, библиотека может содержать коллекцию книг, не наследуясь от книги. Композиция обычно проще для изменения, потому что части можно заменять без перестройки иерархии типов.",
  inheritance:"Наследование моделирует отношение «является» и позволяет производному типу использовать интерфейс базового. Применяйте его, когда объект действительно должен подставляться вместо базового; иначе предпочтите композицию. Публичный интерфейс базового класса становится обязательством для всех наследников.",
  polymorphism:"Полиморфизм через виртуальные функции позволяет вызывать подходящую реализацию через ссылку или указатель на базовый тип. Базовый класс должен иметь виртуальный деструктор, если объекты удаляют через него. Полиморфизм полезен для взаимозаменяемых реализаций, но добавляет сложность времени жизни и владения.",
  "operator-overload":"Перегружайте оператор только тогда, когда его привычный смысл естественно подходит пользовательскому типу. Операция должна быть предсказуемой, согласованной с аналогичными типами и не иметь неожиданных побочных эффектов. Если смысл требует объяснения длиннее обычного вызова метода, лучше назвать метод явно.",
  exceptions:"Исключения предназначены для ошибок, при которых обычное продолжение операции невозможно; они передают управление обработчику выше по стеку. Ловите исключения по константной ссылке и подходящему типу. Не скрывайте ошибку пустым catch: обработайте её, добавьте контекст или завершите операцию с понятным сообщением.",
  "file-streams":"Файловый поток является объектом с состоянием: он может быть открыт, достигнуть конца файла или перейти в ошибочное состояние. Выбирайте режим чтения или записи осознанно и проверяйте поток перед использованием. Потоки автоматически закрываются при выходе из области видимости, что снижает риск забыть закрытие.",
  "read-files":"Оператор >> удобен для последовательных значений, но разбивает текст по пробельным символам; getline сохраняет строку целиком. Цикл чтения должен проверять результат самой операции, а не только eof до чтения. После окончания отдельно различайте нормальный конец файла и ошибку чтения.",
  "write-files":"Запись данных требует согласованного формата, который программа сможет прочитать при следующем запуске. Разделяйте поля однозначно и завершайте записи переводом строки. Если критично сохранить результат, проверяйте поток после записи и учитывайте, что режим открытия может перезаписать прежнее содержимое.",
  "file-errors":"Файловая ошибка может возникнуть из-за пути, прав доступа, нехватки места или неожиданного содержимого. Сообщение должно назвать действие и файл, но не утверждать, что операция прошла успешно. После частичного чтения решите, допустимо ли использовать полученные данные, или операцию нужно отменить.",
  "project-planning":"План превращает общее пожелание в проверяемые сценарии: кто вводит данные, что программа сохраняет и какой результат показывает. Для каждого сценария запишите успешный путь и возможный сбой. Начинайте с минимальной версии, которая решает одну задачу полностью, а не с длинного списка незавершённых функций.",
  modules:"Разделение на заголовки и исходные файлы помогает отделить публичный интерфейс от реализации. Объявления в заголовке должны совпадать с определениями, а защиту от повторного включения нужно добавлять всегда. Не помещайте обычные определения функций в подключаемый заголовок без понимания правил множественного определения.",
  "project-design":"Модель данных должна хранить именно те сведения, которые нужны сценариям программы; лишние поля усложняют проверку и сохранение. Отделяйте ввод/вывод от операций над данными, чтобы логику можно было проверить независимо. До реализации продумайте пустую коллекцию, повторяющиеся записи и неверные значения.",
  "project-implementation":"Вертикальный срез означает, что одна небольшая функция проходит путь от ввода пользователя до корректного результата. После этого добавляйте следующий сценарий и повторно запускайте тесты прежних функций. В конце проверьте не только обычный ввод, но и выход, неизвестную команду, пустые данные и повторный запуск с файлом."
};

const LESSON_VIDEOS = {
  "1-1":{
    id:"ZJScRkNdrUk",
    title:"Уроки C++ / #1 урок - Вводное занятие",
    credit:"Канал-источник: All For All; автор в описании не указан",
    source:"Stepik — курс C++ для начинающих",
    sourceUrl:"https://stepik.org/course/363/syllabus"
  },
  "1-4":{
    id:"jUx3Y2GecMs",
    title:"Программирование на языке C++ — строки и ввод-вывод",
    credit:"Авторы: Александр Смаль, Михаил Кринкин",
    source:"Stepik — курс «Программирование на языке C++»",
    sourceUrl:"https://stepik.org/course/7/"
  },
  "2-4":{
    id:"jUx3Y2GecMs",
    title:"Программирование на языке C++ — строки и ввод-вывод",
    credit:"Авторы: Александр Смаль, Михаил Кринкин",
    source:"Stepik — курс «Программирование на языке C++»",
    sourceUrl:"https://stepik.org/course/7/"
  },
  "4-1":{
    id:"u0RlwUQEsOU",
    title:"Уроки C++ / #4 урок - Условный оператор",
    credit:"Канал-источник: All For All; автор в описании не указан",
    source:"Stepik — курс C++ для начинающих",
    sourceUrl:"https://stepik.org/course/363/syllabus"
  },
  "6-7":{
    id:"JpTQMFW98bk",
    title:"Программирование на языке C++ — многомерные массивы",
    credit:"Авторы: Александр Смаль, Михаил Кринкин",
    source:"Stepik — курс «Программирование на языке C++»",
    sourceUrl:"https://stepik.org/course/7/"
  },
  "6-5":{
    id:"jUx3Y2GecMs",
    title:"Программирование на языке C++ — строки и ввод-вывод",
    credit:"Авторы: Александр Смаль, Михаил Кринкин",
    source:"Stepik — курс «Программирование на языке C++»",
    sourceUrl:"https://stepik.org/course/7/"
  },
  "8-5":{
    id:"anU3MRB4Fos",
    title:"Программирование на языке C++ — указатели и массивы",
    credit:"Авторы: Александр Смаль, Михаил Кринкин",
    source:"Stepik — курс «Программирование на языке C++»",
    sourceUrl:"https://stepik.org/course/7/"
  },
  "9-1":{
    id:"HjbsaaGjIhg",
    title:"Программирование на языке C++ — объекты и классы",
    credit:"Авторы: Александр Смаль, Михаил Кринкин",
    source:"Stepik — курс «Программирование на языке C++»",
    sourceUrl:"https://stepik.org/course/7/"
  }
};

function renderLessonVideo(courseId,lessonId){
  const video=LESSON_VIDEOS[`${courseId}-${lessonId}`];
  if(!video) return "";
  const licenseUrl="https://creativecommons.org/licenses/by-sa/4.0/";
  return `<section class="lesson-video" aria-label="Видеоурок">
    <h3>Видеоурок</h3>
    <div class="lesson-video-frame"><iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(video.id)}" title="${esc(video.title)}" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen></iframe></div>
    <p class="lesson-video-credit"><strong>${esc(video.title)}</strong><br>${esc(video.credit)} · <a href="${esc(video.sourceUrl)}" target="_blank" rel="noopener noreferrer">${esc(video.source)}</a> · <a href="${licenseUrl}" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a></p>
  </section>`;
}

function getLessonMaterial(courseId, lessonId){
  if(courseId===1){
    const intro=INTRO_LESSONS[lessonId-1];
    const extension=INTRO_EXTENSIONS[lessonId-1];
    if(!intro||!extension) return null;
    const title=state.courses.find(course=>course.id===courseId)?.lessonTitles?.[lessonId-1]||"текущую тему";
    return {
      ...intro,
      theory:[intro.theory,extension.theory,INTRO_THEORY_EXPANSIONS[lessonId-1]],
      foundation:COURSE_FOUNDATION_READINGS[courseId]?.[LESSON_FOUNDATION_SECTION_INDEXES[courseId]?.[lessonId-1]],
      extraCode:extension.code,
      hint:`Подумайте, какой небольшой шаг можно проверить отдельно. Особое внимание уделите случаю: ${extension.edge}.`,
      edge:extension.edge,
      mistakes:`Проверьте этапы по порядку и изменяйте по одной детали. Для темы «${title}» отдельно протестируйте: ${extension.edge}.`,
      quizzes:[
        intro.quiz,
        {question:"Какое утверждение соответствует разбору примера?",options:[intro.breakdown[0],"Все значения в примере имеют тип string","Программа всегда работает без проверки"],correct:0,explanation:intro.breakdown[0]},
        {question:`Какой случай особенно важно проверить для темы «${title}»?`,options:[extension.edge,"Только самый простой обычный пример","Случай, не связанный с программой"],correct:0,explanation:`Дополнительно проверьте: ${extension.edge}.`}
      ]
    };
  }
  const guide=COURSE_GUIDES[courseId];
  const topicKey=LESSON_TOPIC_KEYS[courseId]?.[lessonId-1];
  const topic=TOPIC_STUDY_GUIDES[topicKey];
  if(!guide||!topic) return null;
  const title=state.courses.find(course=>course.id===courseId)?.lessonTitles?.[lessonId-1]||"текущую тему";
  return {
    theory:[guide.theory,topic.theory,TOPIC_THEORY_EXPANSIONS[topicKey]],
    foundation:COURSE_FOUNDATION_READINGS[courseId]?.[LESSON_FOUNDATION_SECTION_INDEXES[courseId]?.[lessonId-1]],
    code:topic.code,
    extraCode:guide.code,
    breakdown:topic.breakdown,
    exercise:topic.exercise,
    hint:`Начните с простого примера, затем проверьте граничный случай: ${topic.edge}.`,
    edge:topic.edge,
    mistakes:`Проверьте тип данных и допустимый диапазон; сначала предскажите результат примера, затем запустите программу. Для темы «${title}» отдельно протестируйте граничный случай: ${topic.edge}.`,
    quizzes:[
      topic.quiz,
      {question:"Какое утверждение соответствует разбору примера?",options:[topic.breakdown[0],"Все значения в примере имеют тип string","Программа всегда работает без проверки"],correct:0,explanation:topic.breakdown[0]},
      {question:`Какой случай особенно важно проверить для темы «${title}»?`,options:[topic.edge,"Только самый простой обычный пример","Случай, не связанный с условием темы"],correct:0,explanation:`Граничный тест помогает проверить поведение программы: ${topic.edge}.`}
    ]
  };
}

function renderLessonMaterial(course, lessonId, title){
  const material=getLessonMaterial(course.id,lessonId);
  if(!material) return `<section class="lesson-material" id="lessonMaterial"><p>Материал для этого урока готовится.</p></section>`;
  const theory=Array.isArray(material.theory)?material.theory:[material.theory];
  const quizzes=material.quizzes||[material.quiz];
  const checks=course.lessonChecks?.[lessonId]||{};
  const checkSummary=`Практика: ${checks.practicePassed?"выполнена":"не выполнена"} · тест: ${checks.quizPassed?"пройден":"не пройден"}`;
  return `<section class="lesson-material" id="lessonMaterial" aria-live="polite">
    <header class="lesson-material-head"><div><span class="eyebrow">Материал урока ${lessonId}</span><h2>${esc(title)}</h2></div><button class="secondary" id="closeLessonMaterial" data-course-id="${course.id}">Закрыть</button></header>
    ${course.id===1?"":`<p class="lesson-material-focus">Курс «${esc(course.title)}» · тема урока: «${esc(title)}»</p>`}
    ${renderLessonVideo(course.id,lessonId)}
    <h3>Теория: основа</h3><p>${esc(theory[0])}</p>
    ${theory.slice(1).map((paragraph,index)=>`<h3>${index===0?"Разбираем тему глубже":"Подробное объяснение"}</h3><p>${esc(paragraph)}</p>`).join("")}
    ${material.foundation?`<section class="lesson-foundation"><h3>Фундамент темы: ${esc(material.foundation.title)}</h3>${material.foundation.paragraphs.map(paragraph=>`<p>${esc(paragraph)}</p>`).join("")}</section>`:""}
    <h3>Пример 1: по теме урока</h3><pre class="lesson-code"><code>${esc(material.code)}</code></pre>
    <h3>Разбор</h3><ul>${material.breakdown.map(item=>`<li>${esc(item)}</li>`).join("")}</ul>
    ${material.extraCode?`<h3>Пример 2: применение в курсе</h3><pre class="lesson-code"><code>${esc(material.extraCode)}</code></pre>`:""}
    <p>Некоторые блоки показывают фрагмент кода, а не самостоятельную программу. Для запуска поместите команды в подходящее место и подключите необходимые заголовки.</p>
    ${renderLessonPractice(course,lessonId,material)}
    ${material.mistakes?`<div class="lesson-practice"><h3>Как не ошибиться</h3><p>${esc(material.mistakes)}</p></div>`:""}
    <div class="lesson-completion-gate"><strong>Чтобы завершить урок</strong><p>Запустите программу без ошибок, сверьте ответ с условием и подтвердите проверку. Затем правильно ответьте на все вопросы теста.</p><p data-lesson-check-status="${course.id}-${lessonId}" role="status">${checkSummary}</p></div>
    <div class="lesson-quiz"><h3>Тест: ${quizzes.length} вопроса</h3>${quizzes.map((quiz,questionIndex)=>`<div class="lesson-quiz-question"><p><strong>${questionIndex+1}.</strong> ${esc(quiz.question)}</p><div class="lesson-quiz-options">${quiz.options.map((option,index)=>`<button class="secondary" data-lesson-quiz="${index}" data-quiz-question="${questionIndex}" data-course-id="${course.id}" data-lesson-id="${lessonId}">${esc(option)}</button>`).join("")}</div><p id="lessonQuizFeedback-${questionIndex}" aria-live="polite"></p></div>`).join("")}</div>
  </section>`;
}

function starterCppCode(){
  return `#include <iostream>\n\nint main() {\n    // Напиши решение для этой темы\n    return 0;\n}`;
}

function renderLessonPractice(course,lessonId,material){
  const key=`${course.id}-${lessonId}`;
  const code=state.lessonDrafts[key]??starterCppCode();
  return `<section class="lesson-practice-workbench" aria-labelledby="lessonPracticeTitle">
    <div class="lesson-practice-intro">
      <div class="lesson-task-visual">
        <img class="lesson-task-art" src="${courseIllustration(course.id)}" alt="" loading="lazy">
        <div class="lesson-art-code"><span>ФРАГМЕНТ КОДА</span><code>${esc(lessonPreviewCode(material.code))}</code></div>
      </div>
      <header class="lesson-practice-heading"><div><span class="eyebrow">Практика по теме</span><h3 id="lessonPracticeTitle">${esc(material.exercise||"Закрепите материал урока небольшим заданием.")}</h3></div><span class="lesson-practice-tag">Задание ${lessonId}</span></header>
    </div>
    <details class="lesson-hint"><summary>Открыть подсказку</summary><p>${esc(material.hint||"Разбейте задание на маленькие шаги и проверьте результат на простом примере.")}</p></details>
    <label class="lesson-editor-label" for="lesson-code-${key}">Код программы</label>
    <textarea class="lesson-code-editor" id="lesson-code-${key}" data-lesson-code="${key}" spellcheck="false" autocapitalize="off" autocomplete="off">${esc(code)}</textarea>
    <label class="lesson-editor-label" for="lesson-input-${key}">Входные данные (stdin)</label>
    <textarea class="lesson-input" id="lesson-input-${key}" data-lesson-input="${key}" spellcheck="false" placeholder="Введите данные для программы, если они нужны"></textarea>
    <div class="lesson-run-actions"><button class="primary" type="button" data-run-lesson="${key}">Запустить</button><button class="secondary" type="button" data-stop-lesson="${key}" hidden>Остановить</button></div>
    <p class="lesson-run-status" id="lesson-status-${key}" role="status" aria-live="polite">Готово к запуску.</p>
    <div class="lesson-run-output" id="lesson-output-${key}" aria-label="Вывод программы" aria-live="polite">Здесь появится результат выполнения.</div>
    <button class="secondary lesson-practice-confirm" type="button" data-confirm-lesson-practice="${key}" hidden>Подтвердить: результат соответствует условию</button>
    <p class="lesson-practice-check">После запуска сравните вывод с условием и примерами из урока. Для первого запуска потребуется загрузить компилятор (~23 МБ).</p>
  </section>`;
}

function renderCourse(id){
  const c=state.courses.find(x=>x.id===id)||state.courses[0];
  if(!c){app.innerHTML='<div class="panel">Курс не найден или был удалён.</div>';return;}
  const lessons=c.lessonTitles||[];
  const completed=new Set(c.completedLessons||[]);
  const certificate=state.certificates.find(item=>item.courseId===c.id);
  const activeLessonId=state.activeLesson?.courseId===c.id?state.activeLesson.lessonId:null;
  const nextLesson=lessons.findIndex((_,index)=>!completed.has(index+1))+1||1;
  app.innerHTML=`<div class="page-title"><h1>${esc(c.title)}</h1><p>${esc(c.description)}</p></div>
    <div class="course-detail">
      <div><div class="panel"><div class="section-head" style="margin-top:0"><div><h2>Программа курса</h2><p>${c.lessons} уроков · в каждой теме есть практика и тест · ${esc(c.duration)}</p></div></div>
      ${renderCourseTheory(c)}
      <section class="proctor-card ${state.proctoringCourse===c.id?"is-active":""}" aria-labelledby="proctorTitle">
        <header class="proctor-card-head">
          <span class="proctor-mark" aria-hidden="true">◉</span>
          <div><span class="proctor-kicker">Добровольный режим контроля</span><h3 id="proctorTitle">Прокторинг</h3></div>
          <span class="proctor-state">${state.proctoringCourse===c.id?"Включён":"Выключен"}</span>
        </header>
        <p><strong>Только с вашего согласия.</strong> Пока вы не включили режим кнопкой ниже, события не фиксируются.</p>
        <div class="proctor-facts"><span>Фиксируются: уход со вкладки, копирование и вставка</span><span>−1 балл за каждое событие</span><span>Камера и микрофон не используются</span></div>
        <div class="proctor-controls"><button class="${state.proctoringCourse===c.id?"secondary":"primary"}" id="toggleProctor" data-course-id="${c.id}" aria-pressed="${state.proctoringCourse===c.id}">${state.proctoringCourse===c.id?"Остановить прокторинг":"Я согласен — включить прокторинг"}</button><span>${state.proctoringCourse===c.id?"Режим активен · события фиксируются":"Включение добровольное; режим можно остановить в любой момент."}</span></div>
      </section>
      <div class="lesson-list">${lessons.map((name,i)=>{
        const lessonId=i+1;
        const checks=c.lessonChecks?.[lessonId]||{};
        const canComplete=completed.has(lessonId)||(checks.practicePassed&&checks.quizPassed);
        const checkSummary=`Практика: ${checks.practicePassed?"выполнена":"не выполнена"} · тест: ${checks.quizPassed?"пройден":"не пройден"}`;
        return `<div class="lesson ${completed.has(lessonId)?"done":""} ${activeLessonId===lessonId?"selected":""}"><span class="lesson-index">${completed.has(lessonId)?"✓":lessonId}</span><span class="lesson-name"><strong>${esc(name)}</strong><small>${completed.has(lessonId)?"Оценка понимания: "+(c.confidence?.[lessonId]||3)+"/3":"Теория · пример · практика · тест"}</small><small class="lesson-check-summary" data-lesson-check-status="${c.id}-${lessonId}">${checkSummary}</small><button class="lesson-open" data-open-lesson="${lessonId}" data-course-id="${c.id}">Открыть урок →</button></span><span class="lesson-status">${completed.has(lessonId)?"Пройден":"Не пройден"}</span><select aria-label="Самооценка понимания" class="confidence-select" id="confidence-${lessonId}"><option value="1" ${c.confidence?.[lessonId]===1?"selected":""}>Повторить</option><option value="2" ${(!c.confidence?.[lessonId]||c.confidence?.[lessonId]===2)?"selected":""}>Понятно</option><option value="3" ${c.confidence?.[lessonId]===3?"selected":""}>Уверенно</option></select><button class="lesson-complete" data-complete-lesson="${lessonId}" data-course-id="${c.id}" ${canComplete?"":"disabled"}>${completed.has(lessonId)?"Сохранить оценку":"Завершить"}</button></div>`;
      }).join("")}</div>
      ${activeLessonId?renderLessonMaterial(c,activeLessonId,lessons[activeLessonId-1]):`<div class="lesson-material-empty" id="lessonMaterial"><strong>Материалы курса</strong><p>Выберите урок: в его материале будут объяснение, пример, практика с подсказкой и тест.</p></div>`}
      ${certificate?`<section class="course-certificate"><div><strong>Курс завершён — сертификат готов</strong><p>${esc(certificate.certificateNumber)} · ${esc(formatProfileDate(certificate.issuedAt))}</p></div><button class="primary" data-open-certificate="${certificate.id}">Открыть сертификат</button></section>`:c.percent===100&&state.certificateError?`<p class="certificate-error" role="alert">Сертификат временно недоступен: ${esc(state.certificateError)}</p>`:""}
      </div></div>
      <aside><div class="panel detail-progress"><h3>Прогресс курса</h3><div class="ring" style="--v:${c.percent}%">${c.percent}%</div><span class="muted">${completed.size} из ${lessons.length} уроков</span><button class="primary" style="width:100%;margin-top:14px" data-open-lesson="${nextLesson}" data-course-id="${c.id}">${activeLessonId?"Продолжить урок":"Начать обучение"}</button></div></aside>
    </div>`;
}

async function renderProfile(){
  if(!state.user){openAuth("login");return;}
  state.avatarDraft=undefined;
  let proctoringEvents=[];
  let proctoringHistoryError="";
  await Promise.all([
    api("/api/proctoring/violations").then(data=>{
      if(!Array.isArray(data.events))throw new Error("Сервер вернул некорректную историю прокторинга.");
      proctoringEvents=data.events;
    }).catch(error=>{
      proctoringHistoryError=error.message;
    }),
    refreshCertificates().catch(error=>{
      state.certificateError=error.message;
    }),
    refreshProgress(),
    api("/api/courses").then(data=>state.courses=data)
  ]);
  const p=state.progress||{};
  const recentActivity=Array.isArray(p.recentActivity)?p.recentActivity:[];
  const latestLesson=recentActivity.find(item=>item.type==="lesson");
  const currentCourse=state.courses.find(c=>c.id===latestLesson?.courseId&&c.percent<100)
    ||state.courses.find(c=>c.percent>0&&c.percent<100)
    ||state.courses.find(c=>c.percent<100);
  const totalLessons=p.totalLessons||0;
  const overallPercent=p.percent||0;
  const points=p.points??state.user.points??0;
  const completedLessons=p.completedTasks||0;
  const coursesDone=p.completedCourses||0;
  const missionsDone=p.completedMissions||0;
  const certificates=state.certificates;
  const completedSet=new Set(currentCourse?.completedLessons||[]);
  const nextLessonIndex=(currentCourse?.lessonTitles||[]).findIndex((_,index)=>!completedSet.has(index+1));
  const nextLesson=nextLessonIndex>=0?nextLessonIndex+1:1;
  const avatarMarkup=state.user.avatarData
    ?`<img src="${esc(state.user.avatarData)}" alt="Фото профиля ${esc(state.user.name)}">`
    :`<span class="avatar-fallback">${esc((state.user.name[0]||"У").toUpperCase())}</span>`;
  const badges=[
    {icon:"⌘",title:"Первый шаг",description:"Завершён первый урок",earned:completedLessons>=1},
    {icon:"✓",title:"Первый курс",description:"Завершён полный курс",earned:coursesDone>=1},
    {icon:"✦",title:"Практик",description:"Выполнено 5 заданий",earned:missionsDone>=5},
    {icon:"7",title:"Неделя учёбы",description:"Серия занятий — 7 дней",earned:(p.currentStreak||0)>=7},
    {icon:"★",title:"Мастер опыта",description:"Набрано 500 баллов",earned:points>=500},
    {icon:"10",title:"Десять уроков",description:"Пройдено 10 уроков",earned:completedLessons>=10},
    {icon:"◇",title:"Сертифицирован",description:"Получен сертификат за завершённый курс",earned:certificates.length>0}
  ];
  const activityMarkup=recentActivity.length?recentActivity.map(item=>{
    const isMission=item.type==="mission";
    const detail=isMission?"Практическое задание":`${item.courseTitle||"Курс"}${item.confidence?` · понимание ${item.confidence}/3`:""}`;
    return `<article class="profile-activity-item"><span class="profile-activity-icon ${isMission?"mission":""}" aria-hidden="true">${isMission?"✦":"✓"}</span><div><strong>${esc(item.title)}</strong><small>${esc(detail)}</small></div><time>${esc(formatProfileDate(item.completedAt))}</time></article>`;
  }).join(""):`<p class="profile-empty">Здесь появится история пройденных уроков и практических заданий.</p>`;
  const proctoringEventLabels={tab_hidden:"Вкладка стала неактивной",copy:"Копирование",paste:"Вставка",cut:"Вырезание"};
  const proctoringEventsMarkup=proctoringHistoryError
    ?`<p class="profile-proctoring-error" role="alert">Не удалось загрузить историю: ${esc(proctoringHistoryError)}</p>`
    :proctoringEvents.length?proctoringEvents.map(event=>{
    const title=proctoringEventLabels[event.type]||"Событие прокторинга";
    return `<article class="profile-proctoring-event"><span class="profile-proctoring-event-mark" aria-hidden="true">!</span><div><strong>${esc(title)}</strong><small>${esc(event.courseTitle||"Курс")}</small></div><time datetime="${esc(event.createdAt||"")}">${esc(formatProfileDateTime(event.createdAt))}</time></article>`;
  }).join(""):`<p class="profile-empty">Зафиксированных событий пока нет. Список пополняется только при добровольно включённом прокторинге.</p>`;
  const proctoringEventsCount=proctoringHistoryError?"Недоступна":proctoringEvents.length;
  const coursesMarkup=state.courses.map(course=>{
    const percent=course.percent||0;
    return `<article class="profile-course-item"><div class="profile-course-heading"><div><strong>${esc(course.title)}</strong><small>${course.completedLessons?.length||0} из ${course.lessons} уроков · ${statusLabel(course.status)}</small></div><span>${percent}%</span></div><div class="progress-track" role="progressbar" aria-label="Прогресс: ${esc(course.title)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><div style="width:${percent}%"></div></div><button class="text-button" data-go="course" data-id="${course.id}">${percent===100?"Повторить курс":"Открыть курс"} →</button></article>`;
  }).join("");
  app.innerHTML=`<div class="page-title"><h1>Личный кабинет</h1><p>Твой профиль, успехи и следующий шаг в обучении</p></div>
    <section class="profile-overview">
      <div class="profile-identity">
        <div class="profile-avatar-column">
          <div class="profile-avatar" id="profileAvatarPreview">${avatarMarkup}</div>
          <input id="profileAvatarInput" class="visually-hidden" type="file" accept="image/jpeg,image/png,image/webp" aria-label="Выбрать фото профиля">
          <div class="profile-avatar-actions"><label class="profile-photo-button" for="profileAvatarInput">Загрузить фото</label><button type="button" class="profile-remove-photo" data-avatar-remove ${state.user.avatarData?"":"hidden"}>Убрать</button></div>
          <button type="button" class="profile-photo-save" id="saveProfilePhotoButton" disabled>Сохранить фото</button>
          <p class="profile-photo-status" id="profilePhotoStatus" role="status">Выбери фото и нажми «Сохранить фото».</p>
        </div>
        <div class="profile-identity-copy">
          <div class="profile-chips"><span>${state.user.role==="admin"?"Администратор":"Ученик"}</span><span>${esc(state.user.experienceLevel||"Начинающий")}</span></div>
          <h2>${esc(state.user.name)}</h2><p class="profile-email">${esc(state.user.email||"")}</p>
          <p class="profile-about" id="profileAboutPreview">${esc(state.user.about||"Добавь короткое описание о себе в настройках профиля.")}</p>
          <section class="profile-goal-card" aria-labelledby="profileGoalTitle">
            <div class="profile-goal-heading"><div><span id="profileGoalTitle">МОЯ ЦЕЛЬ</span><small>Запиши результат, к которому хочешь прийти</small></div><span class="profile-goal-icon" aria-hidden="true">✦</span></div>
            <textarea class="profile-goal-input" id="profileGoalInput" maxlength="160" rows="2" placeholder="Например: создать свой первый проект на C++">${esc(state.user.learningGoal||"")}</textarea>
            <div class="profile-goal-suggestions" aria-label="Примеры учебных целей">
              <button type="button" data-goal-suggestion="Пройти курс Введение в C++ и закрепить основы на практике">Пройти первый курс</button>
              <button type="button" data-goal-suggestion="Решить 10 практических задач по C++">Решить 10 задач</button>
              <button type="button" data-goal-suggestion="Создать свой консольный проект на C++">Создать проект</button>
            </div>
            <div class="profile-goal-footer"><small id="profileGoalCount">${(state.user.learningGoal||"").length}/160</small><button type="button" class="profile-goal-save" id="saveProfileGoalButton" disabled>Сохранить цель</button></div>
            <p class="profile-goal-status" id="profileGoalStatus" role="status"></p>
          </section>
        </div>
      </div>
      <div class="profile-overview-progress"><div><span>Общий прогресс</span><strong>${overallPercent}%</strong></div><div class="progress-track" role="progressbar" aria-label="Общий учебный прогресс" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${overallPercent}"><div style="width:${overallPercent}%"></div></div><p>${completedLessons} из ${totalLessons} уроков завершено</p></div>
    </section>
    <section class="stats-grid profile-stats-grid" aria-label="Учебная статистика">
      <article class="stat-card"><span>Общий прогресс</span><strong>${overallPercent}%</strong><small>по всем курсам</small></article>
      <article class="stat-card"><span>Завершено курсов</span><strong>${coursesDone}<i> / ${state.courses.length}</i></strong><small>полностью пройдено</small></article>
      <article class="stat-card"><span>Пройдено уроков</span><strong>${completedLessons}<i> / ${totalLessons}</i></strong><small>теория, практика и тесты</small></article>
      <article class="stat-card"><span>Баллы</span><strong>${points}</strong><small>за обучение и задания</small></article>
      <article class="stat-card"><span>Серия занятий</span><strong>${p.currentStreak||0}<i> дн.</i></strong><small>${p.studyDays||0} учебных дней всего</small></article>
      <article class="stat-card"><span>Практические задания</span><strong>${missionsDone}</strong><small>выполнено самостоятельно</small></article>
    </section>
    <div class="profile-dashboard">
      <div class="profile-main-column">
        <section class="panel profile-next-step">
          <div class="profile-section-heading"><div><span class="eyebrow">ТВОЙ СЛЕДУЮЩИЙ ШАГ</span><h2>${currentCourse?esc(currentCourse.title):"Все курсы завершены!"}</h2><p>${currentCourse?`Урок ${nextLesson} · ${currentCourse.percent||0}% курса пройдено`:"Можно повторить материалы или выбрать новую практическую цель."}</p></div><span class="profile-step-mark" aria-hidden="true">→</span></div>
          ${currentCourse?`<div class="progress-track"><div style="width:${currentCourse.percent||0}%"></div></div><button class="primary" data-go="course" data-id="${currentCourse.id}">${currentCourse.percent?"Продолжить обучение":"Начать первый урок"}</button>`:`<button class="primary" data-go="achievements">Посмотреть достижения</button>`}
        </section>
        <section class="panel profile-courses-panel"><div class="profile-section-heading"><div><h2>Прогресс по курсам</h2><p>Все темы и твои результаты</p></div><span class="profile-count">${state.courses.length} курсов</span></div><div class="profile-course-list">${coursesMarkup}</div></section>
        <section class="panel profile-history-panel"><div class="profile-section-heading"><div><h2>Недавняя активность</h2><p>Последние сохранённые результаты обучения</p></div></div><div class="profile-activity-list">${activityMarkup}</div></section>
      </div>
      <aside class="profile-side-column">
        <section class="panel profile-edit-panel"><div class="profile-section-heading"><div><h2>О себе</h2><p>Описание видно только тебе</p></div></div>
          <p class="profile-edit-note">Описание сразу появится в карточке рядом с фото. Нажми «Сохранить профиль», чтобы применить изменения.</p>
          <form id="profileForm" class="profile-form">
            <label>Имя<input name="name" value="${esc(state.user.name)}" minlength="2" maxlength="40" autocomplete="name" required></label>
            <label>О себе<textarea id="profileAboutInput" name="about" rows="3" maxlength="280" placeholder="Например: изучаю C++ для олимпиад">${esc(state.user.about||"")}</textarea></label>
            <div class="profile-field-meta"><small>Расскажи об интересах и опыте — без личных контактов.</small><small id="profileAboutCount">${(state.user.about||"").length}/280</small></div>
            <label>Уровень<select name="experienceLevel"><option ${state.user.experienceLevel==="Начинающий"?"selected":""}>Начинающий</option><option ${state.user.experienceLevel==="Средний"?"selected":""}>Средний</option><option ${state.user.experienceLevel==="Продвинутый"?"selected":""}>Продвинутый</option></select></label>
            <button type="submit" class="primary" id="saveProfileButton">Сохранить профиль</button><p class="profile-save-status" id="profileSaveStatus" role="status"></p>
          </form>
        </section>
        <section class="panel profile-achievements-panel"><div class="profile-section-heading"><div><h2>Достижения</h2><p>${badges.filter(badge=>badge.earned).length} из ${badges.length} получено</p></div></div><div class="profile-badges">${badges.map(badge=>`<div class="profile-badge ${badge.earned?"earned":"locked"}"><span aria-hidden="true">${badge.icon}</span><div><strong>${badge.title}</strong><small>${badge.description}</small></div></div>`).join("")}</div></section>
        <section class="panel profile-learning-summary"><div class="profile-section-heading"><div><h2>Как идёт обучение</h2><p>По твоим отметкам в уроках</p></div></div><div class="profile-summary-row"><span>Средняя уверенность</span><strong>${p.averageConfidence||0} / 3</strong></div><div class="profile-summary-row"><span>События прокторинга</span><strong>${p.violations||0}</strong></div><p class="profile-summary-note">Прокторинг отмечает только события во время добровольно включённого режима. Камера и микрофон не используются.</p></section>
        <section class="panel profile-proctoring-panel"><div class="profile-section-heading"><div><h2>История прокторинга</h2><p>Все события по курсам</p></div><span class="profile-count">Событий: ${proctoringEventsCount}</span></div><div class="profile-proctoring-list" aria-label="Список событий прокторинга">${proctoringEventsMarkup}</div><p class="profile-summary-note">Вкладка могла стать неактивной из-за переключения или сворачивания окна. За событие списывается 1 балл, но баланс не опускается ниже нуля.</p></section>
      </aside>
    </div>`;
}

function renderAchievements(){
  const certificateEarned=state.certificates.length>0;
  const achievements=[["Первые строки","Запустил первую программу","✓",true],["Первый курс","Завершил курс C++","Ⅰ",true],["Решатель задач","Выполнил 5 миссий","⌘",true],["Сертифицирован","Получил первый сертификат","◇",!certificateEarned],["Без ошибок","Прошёл тест без ошибок","A",true],["На пути к мастеру","Набрал 1000 XP","★",true],["Полный курс","Завершил все 10 курсов","10",true],["Настойчивость","Учился 7 дней подряд","7",true]];
  const certificateCards=state.certificates.map(certificate=>`<article class="profile-certificate-item"><div><strong>${esc(certificate.courseTitle)}</strong><small>${esc(certificate.certificateNumber)} · выдан ${esc(formatProfileDate(certificate.issuedAt))}</small></div><button type="button" class="secondary" data-open-certificate="${certificate.id}">Открыть / PDF</button></article>`).join("");
  const certificateContent=!state.user
    ?`<div class="certificates-empty"><p>Войди в аккаунт, чтобы увидеть свои сертификаты и скачать их в PDF.</p><button class="primary" type="button" id="achievementsCertificatesLogin">Войти в аккаунт</button></div>`
    :state.certificateError
      ?`<p class="certificate-error" role="alert">Не удалось загрузить сертификаты: ${esc(state.certificateError)}</p>`
      :certificateCards||`<div class="certificates-empty"><strong>Пока нет сертификатов</strong><p>Заверши все уроки любого курса — и сертификат появится здесь.</p><button class="primary" data-go="courses">Выбрать курс</button></div>`;
  app.innerHTML=`<div class="page-title"><h1>Достижения</h1><p>Награды за прогресс и регулярную практику</p></div>
    <div class="achievement-grid">
      ${achievements.map(a=>`<div class="achievement ${a[3]?"locked":""}"><div class="achievement-icon">${a[2]}</div><h3>${a[0]}</h3><p>${a[1]}</p></div>`).join("")}
    </div>
    <section class="panel achievement-certificates-panel" aria-labelledby="achievementCertificatesTitle">
      <div class="profile-section-heading"><div><span class="eyebrow">НАГРАДЫ ЗА ОБУЧЕНИЕ</span><h2 id="achievementCertificatesTitle">Сертификаты курсов</h2><p>За полностью завершённые курсы</p></div><span class="profile-count">${state.user?state.certificates.length:"—"}</span></div>
      <div class="profile-certificate-list">${certificateContent}</div>
      <p class="profile-certificate-note">Открой сертификат и выбери «Печать» → «Сохранить как PDF». Это учебный сертификат C++Lab, не документ государственного образца.</p>
    </section>`;
}

function openCertificate(certificate){
  $("#certificateOverlay")?.remove();
  const issuedDate=formatProfileDate(certificate.issuedAt);
  document.body.insertAdjacentHTML("beforeend",`<div class="certificate-overlay" id="certificateOverlay" role="dialog" aria-modal="true" aria-labelledby="certificateTitle">
    <div class="certificate-dialog"><div class="certificate-modal-actions"><span>Предварительный просмотр сертификата</span><button type="button" class="secondary" data-certificate-close>Закрыть</button></div>
      <main class="certificate-sheet"><div class="certificate-brand">C++LAB · ОБРАЗОВАТЕЛЬНАЯ ПЛАТФОРМА</div><div class="certificate-eyebrow">Сертификат о завершении курса</div><h1 id="certificateTitle">Сертификат</h1><p class="certificate-intro">Настоящим подтверждается, что</p><div class="certificate-student">${esc(certificate.studentName)}</div><p class="certificate-intro">успешно завершил(а) учебный курс</p><h2 class="certificate-course">${esc(certificate.courseTitle)}</h2><div class="certificate-seal">ПОЛНЫЙ КУРС · ВСЕ УРОКИ ЗАВЕРШЕНЫ</div><p class="certificate-detail">Дата выдачи: ${esc(issuedDate)}</p><p class="certificate-detail">Номер сертификата: ${esc(certificate.certificateNumber)}</p><p class="certificate-detail">Учебный сертификат C++Lab · не является документом государственного образца</p></main>
      <div class="certificate-modal-actions certificate-modal-actions-bottom"><button type="button" class="primary" data-print-certificate>Печать / Сохранить как PDF</button></div>
    </div>
  </div>`);
  const overlay=$("#certificateOverlay");
  overlay.querySelector("[data-certificate-close]").onclick=()=>overlay.remove();
  overlay.querySelector("[data-print-certificate]").onclick=()=>window.print();
  overlay.onclick=event=>{if(event.target===overlay)overlay.remove();};
  overlay.querySelector("[data-certificate-close]").focus();
}

function formatAdminDate(value){
  const date=new Date(value);
  return Number.isNaN(date.getTime())?"—":date.toLocaleString("ru-RU",{day:"numeric",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit"});
}

function renderAdminStudentRows(users,courseFilter="all"){
  const body=$("#adminStudentBody");
  if(!body)return;
  const visibleUsers=courseFilter==="all"?users:users.filter(student=>
    student.courses.some(course=>course.id===Number(courseFilter)&&course.visitCount>0));
  $("#adminStudentCount").textContent=`Показано: ${visibleUsers.length} из ${users.length}`;
  if(!visibleUsers.length){
    body.innerHTML=`<tr><td colspan="5" class="admin-empty">${users.length?"По выбранному курсу посещений пока нет.":"Пока нет зарегистрированных учеников."}</td></tr>`;
    return;
  }
  body.innerHTML=visibleUsers.map(student=>{
    const last=student.lastVisitedCourse;
    const visitedCourses=student.courses.filter(course=>course.visitCount>0).length;
    return `<tr>
      <td><strong>${esc(student.name)}</strong><small>${esc(student.email||"—")}</small></td>
      <td><div class="admin-progress-cell"><strong>${student.progressPercent}%</strong><small>${student.completedLessons}/${student.totalLessons} уроков</small><span class="admin-progress-track"><i style="width:${student.progressPercent}%"></i></span></div></td>
      <td>${student.points}</td>
      <td>${last?`<strong>${esc(last.title)}</strong><small>${formatAdminDate(last.visitedAt)}</small>`:"<span class=\"admin-not-visited\">Не заходил</span>"}</td>
      <td><details class="admin-course-progress"><summary>${visitedCourses} из ${student.courses.length} курсов</summary><div class="admin-course-progress-list">
        ${student.courses.map(course=>`<div class="admin-course-progress-item"><div><strong>${esc(course.title)}</strong><small>${course.visitCount?`${course.visitCount} вход(ов) · последний ${formatAdminDate(course.lastVisitedAt)}`:"Не заходил"}</small></div><div class="admin-course-progress-value"><strong>${course.percent}%</strong><small>${course.completedLessons}/${course.lessons} уроков</small><span class="admin-progress-track"><i style="width:${course.percent}%"></i></span></div></div>`).join("")}
      </div></details></td>
    </tr>`;
  }).join("");
}

async function renderAdmin(){
  if(!state.user || state.user.role!=="admin"){ openAuth("login"); return; }
  const users=await api("/api/users");
  const studentsWithVisits=users.filter(student=>student.courseVisits>0).length;
  const totalVisits=users.reduce((sum,student)=>sum+student.courseVisits,0);
  app.innerHTML=`<div class="page-title"><h1>Администрирование</h1><p>Управление учениками и курсами</p></div>
    <div class="admin-grid">
      <div class="panel"><h3 style="margin-top:0">Добавить курс</h3><form id="courseForm" class="course-form"><input name="title" placeholder="Название курса" required><textarea name="description" placeholder="Описание курса" required></textarea><select name="level"><option>Начальный</option><option>Средний</option><option>Продвинутый</option></select><input name="duration" placeholder="Например, 4 часа" required><textarea name="lessons" placeholder="Один урок на строку" required></textarea><button class="primary" type="submit">Добавить курс</button><div class="form-error" id="courseError"></div></form></div>
      <div class="panel"><h3 style="margin-top:0">Курсы (${state.courses.length})</h3><div class="admin-course-list">${state.courses.map(c=>`<div class="admin-course-row"><span><strong>${esc(c.title)}</strong><small>${c.lessons} уроков · ${esc(c.level)}</small></span><button class="danger-button" data-delete-course="${c.id}">Убрать</button></div>`).join("")}</div></div>
      <section class="panel admin-users" aria-labelledby="adminStudentsTitle">
        <div class="admin-students-heading"><div><h3 id="adminStudentsTitle">Ученики и их прогресс</h3><p>Вход в курс записывается для авторизованных учеников.</p></div><label for="adminCourseFilter">Фильтр по курсу<select id="adminCourseFilter"><option value="all">Все курсы</option>${state.courses.map(course=>`<option value="${course.id}">${esc(course.title)}</option>`).join("")}</select></label></div>
        <div class="admin-student-summary"><div><strong>${users.length}</strong><span>учеников</span></div><div><strong>${studentsWithVisits}</strong><span>заходили в курсы</span></div><div><strong>${totalVisits}</strong><span>всего входов</span></div><small id="adminStudentCount"></small></div>
        <div class="admin-users-table-wrap"><table class="admin-table"><thead><tr><th>Ученик</th><th>Общий прогресс</th><th>Баллы</th><th>Последний вход в курс</th><th>Прогресс по курсам</th></tr></thead><tbody id="adminStudentBody"></tbody></table></div>
      </section>
    </div>`;
  renderAdminStudentRows(users);
  $("#adminCourseFilter").onchange=event=>renderAdminStudentRows(users,event.target.value);
  $("#courseForm").onsubmit=async e=>{
    e.preventDefault();
    const body=Object.fromEntries(new FormData(e.target).entries());
    try{await api("/api/courses",{method:"POST",body:JSON.stringify(body)});state.courses=await api("/api/courses");renderAdmin();toast("Курс добавлен");}
    catch(err){$("#courseError").textContent=err.message;}
  };
}

function openAuth(mode="login", step="request"){
  $("#modalBackdrop").hidden=false;
  state.authPurpose=mode;
  const heading=mode==="login"?"Вход в C++Lab":"Создание аккаунта";
  $("#modal").innerHTML=`<h2>${heading}</h2><p class="muted auth-hint">${step==="request"?(state.pendingCourseId!==null?"Чтобы начать выбранный курс, войдите или создайте аккаунт. На указанную почту придёт одноразовый код.":"На указанную почту придёт одноразовый код для входа."):"Введите код из письма. Он действителен 10 минут."}</p>
    <form id="authForm">${mode==="register"&&step==="request"?'<input name="name" placeholder="Имя" required>':""}<input name="email" type="email" placeholder="Электронная почта" value="${esc(state.authEmail)}" ${step==="verify"?"readonly":""} required>${step==="verify"?'<input name="code" inputmode="numeric" autocomplete="one-time-code" placeholder="6-значный код из письма" minlength="6" maxlength="6" required>':""}<div class="form-error" id="formError"></div><div class="modal-actions">${step==="request"?`<button type="button" class="secondary" id="authSwitch">${mode==="login"?"Создать аккаунт":"Уже есть аккаунт"}</button>`:`<button type="button" class="secondary" id="authBack">Изменить email</button>`}<button type="submit" class="primary">${step==="request"?"Отправить код":"Подтвердить"}</button></div></form>`;
  if(step==="request") $("#authSwitch").onclick=()=>openAuth(mode==="login"?"register":"login");
  else $("#authBack").onclick=()=>openAuth(mode,"request");
  $("#authForm").onsubmit=async e=>{
    e.preventDefault();
    const fd=new FormData(e.target); const body=Object.fromEntries(fd.entries());
    const error=$("#formError");
    try{
      if(step==="request"){
        state.authEmail=body.email.trim().toLowerCase();
        if(mode==="register") state.authName=body.name;
        await api("/api/auth/request",{method:"POST",body:JSON.stringify({email:state.authEmail,purpose:mode,name:state.authName})});
        openAuth(mode,"verify");
      }else{
        const d=await api("/api/auth/verify",{method:"POST",body:JSON.stringify({email:state.authEmail,code:body.code})});
        state.user=d.user;await Promise.all([refreshProgress(),api("/api/courses").then(data=>state.courses=data)]);await refreshCertificates().catch(error=>{state.certificateError=error.message;});updateUser();$("#modalBackdrop").hidden=true;toast("Вход выполнен для "+d.user.email);const pendingCourseId=state.pendingCourseId;state.pendingCourseId=null;const destination=pendingCourseId!==null?"course":state.route==="messages"?"messages":state.route==="achievements"?"achievements":"home";route(destination,pendingCourseId);
      }
    }catch(err){error.textContent=err.message;}
  };
}

function toast(text){const t=$("#toast");t.textContent=text;t.hidden=false;clearTimeout(t.timer);t.timer=setTimeout(()=>t.hidden=true,3000);}

function stopLessonRunner(message=""){
  if(!activeCppRun)return;
  const run=activeCppRun;
  activeCppRun=null;
  clearTimeout(run.compileTimer);
  clearTimeout(run.runTimer);
  run.worker.terminate();
  const status=$(`#lesson-status-${run.key}`);
  const runButton=$(`[data-run-lesson="${run.key}"]`);
  const stopButton=$(`[data-stop-lesson="${run.key}"]`);
  if(status&&message)status.textContent=message;
  if(runButton)runButton.disabled=false;
  if(stopButton)stopButton.hidden=true;
}

function finishLessonRun(run,message){
  if(activeCppRun!==run)return;
  clearTimeout(run.compileTimer);
  clearTimeout(run.runTimer);
  run.worker.terminate();
  activeCppRun=null;
  const status=$(`#lesson-status-${run.key}`);
  const runButton=$(`[data-run-lesson="${run.key}"]`);
  const stopButton=$(`[data-stop-lesson="${run.key}"]`);
  if(status)status.textContent=message;
  if(runButton)runButton.disabled=false;
  if(stopButton)stopButton.hidden=true;
}

function updateLessonOutput(run){
  const output=$(`#lesson-output-${run.key}`);
  if(!output)return;
  const result=run.output;
  output.textContent=[result.stdout,result.stderr?`Ошибки выполнения:\n${result.stderr}`:"",run.diagnostics].filter(Boolean).join("\n")||"Компилятор пока не выдал сообщений.";
}

function startLessonRun(key){
  const codeField=$(`#lesson-code-${key}`);
  const inputField=$(`#lesson-input-${key}`);
  const status=$(`#lesson-status-${key}`);
  const output=$(`#lesson-output-${key}`);
  if(!codeField||!inputField||!status||!output)return;
  if(activeCppRun)stopLessonRunner("Предыдущий запуск остановлен.");
  const code=codeField.value.trim();
  if(!code){
    status.textContent="Добавьте код перед запуском.";
    return;
  }
  const [courseId,lessonId]=key.split("-").map(Number);
  state.lessonDrafts[key]=codeField.value;
  output.textContent="Собираю и запускаю программу...";
  status.textContent="Загружаю компилятор и собираю C++...";
  const runButton=$(`[data-run-lesson="${key}"]`);
  const stopButton=$(`[data-stop-lesson="${key}"]`);
  if(runButton)runButton.disabled=true;
  if(stopButton)stopButton.hidden=false;
  let worker;
  try{
    worker=new Worker("/vendor/clang-in-browser/src/clang-worker.mjs",{type:"module"});
  }catch(error){
    if(status)status.textContent=`Не удалось запустить браузерный компилятор: ${error.message}`;
    if(runButton)runButton.disabled=false;
    if(stopButton)stopButton.hidden=true;
    return;
  }
  const run={worker,key,courseId,lessonId,code,output:{stdout:"",stderr:""},diagnostics:"",compileTimer:null,runTimer:null};
  activeCppRun=run;
  run.compileTimer=setTimeout(()=>{
    if(activeCppRun===run){
      output.textContent+="\nПревышено время загрузки или компиляции. Проверь интернет и попробуй снова.";
      finishLessonRun(run,"Загрузка или компиляция заняла слишком много времени.");
    }
  },120_000);
  worker.onmessage=async({data})=>{
    if(activeCppRun!==run)return;
    if(data.type==="status"){
      if(data.status==="loading")status.textContent="Загружаю Clang для браузера. Первый запуск может занять больше времени...";
      if(data.status==="busy")status.textContent="Компилирую программу...";
      if(data.status==="running"){
        status.textContent="Выполняю программу...";
        clearTimeout(run.runTimer);
        run.runTimer=setTimeout(()=>{
          if(activeCppRun===run){
            output.textContent+="\nПревышено ограничение времени. Возможно, программа зациклилась.";
            finishLessonRun(run,"Запуск остановлен: превышено время выполнения.");
          }
        },8_000);
      }
      return;
    }
    if(data.type==="output"){
      if(Number.isInteger(data.runIndex)){
        run.output[data.stream==="stderr"?"stderr":"stdout"]+=data.text;
      }else{
        run.diagnostics+=data.text;
      }
      updateLessonOutput(run);
      return;
    }
    if(data.type!=="done")return;
    clearTimeout(run.runTimer);
    if(data.compileError){
      finishLessonRun(run,"Ошибка компиляции. Исправьте сообщение в выводе и попробуйте снова.");
      return;
    }
    if(data.complete){
      if(data.exitCode!==0){
        finishLessonRun(run,"Программа завершилась с ошибкой. Проверьте вывод.");
        return;
      }
      state.lessonRunPassed[run.key]=run.code;
      finishLessonRun(run,"Программа запустилась без ошибок. Сверьте результат с условием и подтвердите проверку.");
      const confirmButton=$(`[data-confirm-lesson-practice="${run.key}"]`);
      if(confirmButton)confirmButton.hidden=false;
      return;
    }
    status.textContent="Программа завершена.";
  };
  worker.onerror=event=>{
    if(activeCppRun!==run)return;
    run.diagnostics+=event.message||"Неизвестная ошибка Web Worker.";
    updateLessonOutput(run);
    finishLessonRun(run,"Ошибка браузерного компилятора. Обновите страницу и попробуйте снова.");
  };
  worker.postMessage({type:"run",language:"cpp",code,tests:[inputField.value]});
}

document.addEventListener("input",async event=>{
  const codeField=event.target.closest("[data-lesson-code]");
  if(!codeField)return;
  const key=codeField.dataset.lessonCode;
  state.lessonDrafts[key]=codeField.value;
  delete state.lessonRunPassed[key];
  const confirmButton=$(`[data-confirm-lesson-practice="${key}"]`);
  if(confirmButton)confirmButton.hidden=true;
  const [courseId,lessonId]=key.split("-").map(Number);
  const course=state.courses.find(item=>item.id===courseId);
  const checks=course?.lessonChecks?.[lessonId];
  let resetError="";
  if(checks?.practicePassed&&!course.completedLessons?.includes(lessonId)){
    checks.practicePassed=false;
    updateLessonCompletionUi(courseId,lessonId);
    try{
      await recordLessonCheck(courseId,lessonId,"practice",false);
    }catch(error){
      resetError=`Не удалось сбросить результат после изменения кода: ${error.message}`;
    }
  }
  if(activeCppRun?.key===key)stopLessonRunner("Код изменён. Запустите программу ещё раз.");
  const output=$(`#lesson-output-${key}`);
  if(output)output.textContent="Решение изменено. Запустите программу, чтобы увидеть новый результат.";
  const status=$(`#lesson-status-${key}`);
  if(status)status.textContent=resetError||"Код изменён. Запустите программу, чтобы проверить новое решение.";
});

document.addEventListener("click",async e=>{
  const confirmPractice=e.target.closest("[data-confirm-lesson-practice]");
  if(confirmPractice){
    const key=confirmPractice.dataset.confirmLessonPractice;
    const [courseId,lessonId]=key.split("-").map(Number);
    const codeField=$(`#lesson-code-${key}`);
    if(!codeField||state.lessonRunPassed[key]!==codeField.value.trim()){
      confirmPractice.hidden=true;
      toast("Сначала запустите актуальную версию программы без ошибок.");
      return;
    }
    confirmPractice.disabled=true;
    try{
      await recordLessonCheck(courseId,lessonId,"practice");
      confirmPractice.hidden=true;
      const status=$(`#lesson-status-${key}`);
      if(status)status.textContent="Проверка практики сохранена.";
    }catch(error){
      toast(error.message);
    }finally{
      confirmPractice.disabled=false;
    }
    return;
  }
  const goalSuggestion=e.target.closest("[data-goal-suggestion]");
  if(goalSuggestion){
    const goal=$("#profileGoalInput");
    goal.value=goalSuggestion.dataset.goalSuggestion;
    goal.dispatchEvent(new Event("input",{bubbles:true}));
    goal.focus();
    return;
  }
  const saveGoal=e.target.closest("#saveProfileGoalButton");
  if(saveGoal){
    const goal=$("#profileGoalInput");
    const status=$("#profileGoalStatus");
    const learningGoal=goal.value.trim();
    saveGoal.disabled=true;
    status.textContent="Сохраняем цель…";
    try{
      const result=await api("/api/profile",{method:"POST",body:JSON.stringify({
        name:state.user.name,
        about:state.user.about||"",
        learningGoal,
        experienceLevel:state.user.experienceLevel||"Начинающий"
      })});
      state.user=result.user;
      updateUser();
      goal.value=state.user.learningGoal||"";
      $("#profileGoalCount").textContent=`${goal.value.length}/160`;
      status.textContent="Цель сохранена.";
    }catch(error){
      status.textContent=error.message;
      saveGoal.disabled=false;
    }
    return;
  }
  const saveAvatar=e.target.closest("#saveProfilePhotoButton");
  if(saveAvatar){
    if(state.avatarDraft===undefined)return;
    const status=$("#profilePhotoStatus");
    const fileInput=$("#profileAvatarInput");
    const removeButton=$("[data-avatar-remove]");
    const saveProfileButton=$("#saveProfileButton");
    saveAvatar.disabled=true;
    fileInput.disabled=true;
    removeButton.disabled=true;
    if(saveProfileButton)saveProfileButton.disabled=true;
    status.textContent="Сохраняем фото…";
    try{
      const result=await api("/api/profile",{method:"POST",body:JSON.stringify({
        name:state.user.name,
        about:state.user.about||"",
        learningGoal:$("#profileGoalInput")?.value.trim()??state.user.learningGoal??"",
        experienceLevel:state.user.experienceLevel||"Начинающий",
        avatarData:state.avatarDraft
      })});
      state.user=result.user;
      state.avatarDraft=undefined;
      setProfileAvatarPreview(state.user.avatarData,state.user.name);
      updateUser();
      removeButton.hidden=!state.user.avatarData;
      status.textContent=state.user.avatarData?"Фото сохранено в профиле.":"Фото удалено из профиля.";
    }catch(error){
      status.textContent=error.message;
      saveAvatar.disabled=false;
    }finally{
      fileInput.disabled=false;
      removeButton.disabled=false;
      if(saveProfileButton)saveProfileButton.disabled=false;
    }
    return;
  }
  const removeAvatar=e.target.closest("[data-avatar-remove]");
  if(removeAvatar){
    state.avatarDraft=null;
    setProfileAvatarPreview(null);
    removeAvatar.hidden=true;
    $("#saveProfilePhotoButton").disabled=false;
    $("#profilePhotoStatus").textContent="Фото будет удалено после нажатия «Сохранить фото».";
    return;
  }
  const nav=e.target.closest("[data-route]");
  if(nav){route(nav.dataset.route);return;}
  const go=e.target.closest("[data-go]");
  if(go){route(go.dataset.go,go.dataset.id);return;}
  const course=e.target.closest("[data-course]");
  if(course&&!e.target.closest("[data-course-analysis]")){route("course",course.dataset.course);return;}
  const runLesson=e.target.closest("[data-run-lesson]");
  if(runLesson){startLessonRun(runLesson.dataset.runLesson);return;}
  const stopLesson=e.target.closest("[data-stop-lesson]");
  if(stopLesson){stopLessonRunner("Выполнение остановлено.");return;}
  const filter=e.target.closest("[data-filter]");
  if(filter){document.querySelectorAll("[data-filter]").forEach(b=>b.classList.remove("active"));filter.classList.add("active");filterCourses();}
});

document.addEventListener("click",event=>{
  const toggle=event.target.closest("[data-review-toggle]");
  if(toggle){
    if(!state.user){openAuth("login");return;}
    const mount=$("#reviewFormContainer");
    if(!mount)return;
    if(!mount.hidden){mount.hidden=true;mount.replaceChildren();return;}
    mount.innerHTML=reviewForm(state.reviews?.myReview);
    mount.hidden=false;
    mount.scrollIntoView({behavior:"smooth",block:"nearest"});
    if(!state.reviews?.myReview)$("#reviewText")?.focus();
    return;
  }
  const rating=event.target.closest("[data-review-rating]");
  if(rating){
    const value=Number(rating.dataset.reviewRating);
    $("#reviewRating").value=String(value);
    document.querySelectorAll("[data-review-rating]").forEach(star=>{
      const selected=Number(star.dataset.reviewRating)===value;
      star.setAttribute("aria-checked",String(selected));
      star.classList.toggle("selected",Number(star.dataset.reviewRating)<=value);
    });
    $("#reviewRatingLabel").textContent=`${value} из 5`;
    return;
  }
  if(event.target.closest("[data-review-cancel]")){
    const mount=$("#reviewFormContainer");
    if(mount){mount.hidden=true;mount.replaceChildren();}
    return;
  }
  if(event.target.closest("[data-review-retry]"))loadReviews();
});

document.addEventListener("input",event=>{
  if(event.target.id==="profileAboutInput"){
    const value=event.target.value;
    $("#profileAboutCount").textContent=`${value.length}/280`;
    $("#profileAboutPreview").textContent=value.trim()||"Добавь короткое описание о себе в настройках профиля.";
  }
  if(event.target.id==="profileGoalInput"){
    const value=event.target.value;
    $("#profileGoalCount").textContent=`${value.length}/160`;
    $("#saveProfileGoalButton").disabled=value=== (state.user.learningGoal||"");
    $("#profileGoalStatus").textContent=value===(state.user.learningGoal||"")?"":"Есть несохранённые изменения.";
  }
  if(event.target.id==="reviewText"){
    const counter=$("#reviewCharCount");
    if(counter)counter.textContent=`${event.target.value.length}/500`;
  }
});

document.addEventListener("change",async event=>{
  if(event.target.id!=="profileAvatarInput")return;
  const file=event.target.files?.[0];
  if(!file)return;
  const status=$("#profilePhotoStatus");
  const saveButton=$("#saveProfilePhotoButton");
  state.avatarDraft=undefined;
  saveButton.disabled=true;
  status.textContent="Подготавливаем фото…";
  try{
    state.avatarDraft=await prepareAvatar(file);
    setProfileAvatarPreview(state.avatarDraft);
    $("[data-avatar-remove]").hidden=false;
    saveButton.disabled=false;
    status.textContent="Фото готово. Нажми «Сохранить фото», чтобы применить.";
    event.target.value="";
  }catch(error){
    status.textContent=error.message;
    setProfileAvatarPreview(state.user.avatarData,state.user.name);
    $("[data-avatar-remove]").hidden=!state.user.avatarData;
    event.target.value="";
  }
});

document.addEventListener("submit",async event=>{
  const form=event.target.closest("#profileForm");
  if(!form)return;
  event.preventDefault();
  const status=$("#profileSaveStatus");
  const submit=$("#saveProfileButton");
  const payload={
    name:form.elements.name.value,
    about:form.elements.about.value,
    learningGoal:state.user.learningGoal||"",
    experienceLevel:form.elements.experienceLevel.value
  };
  if(state.avatarDraft!==undefined)payload.avatarData=state.avatarDraft;
  submit.disabled=true;
  status.textContent="Сохраняем профиль…";
  try{
    const result=await api("/api/profile",{method:"POST",body:JSON.stringify(payload)});
    state.user=result.user;
    state.avatarDraft=undefined;
    updateUser();
    toast("Профиль сохранён");
    await renderProfile();
  }catch(error){
    status.textContent=error.message;
    submit.disabled=false;
  }
});

document.addEventListener("submit",async event=>{
  const form=event.target.closest("#reviewForm");
  if(!form)return;
  event.preventDefault();
  if(!state.user){openAuth("login");return;}
  const rating=Number($("#reviewRating").value);
  const body=$("#reviewText").value.trim();
  const status=$("#reviewFormStatus");
  if(!rating){status.textContent="Выберите оценку от 1 до 5 звёзд.";return;}
  if(body.length<5){status.textContent="Напишите отзыв не короче 5 символов.";return;}
  const submit=form.querySelector('[type="submit"]');
  submit.disabled=true;
  status.textContent="Сохраняем отзыв…";
  try{
    await api("/api/reviews",{method:"POST",body:JSON.stringify({rating,body,showName:$("#reviewShowName").checked})});
    toast("Спасибо! Ваш отзыв опубликован.");
    await loadReviews();
  }catch(error){
    status.textContent=error.message;
  }finally{
    submit.disabled=false;
  }
});

$("#menuToggle").onclick=()=>$("#sidebar").classList.toggle("open");
$("#authButton").onclick=async()=>{if(state.user){await api("/api/logout",{method:"POST"});state.user=null;state.progress=null;state.courses=await api("/api/courses");updateUser();toast("Вы вышли из аккаунта");route("home");}else openAuth("login");};
$("#modalBackdrop").onclick=e=>{if(e.target===e.currentTarget){e.currentTarget.hidden=true;state.pendingCourseId=null;}};
$("#searchButton").onclick=()=>route("courses");

$("#siteAiToggle").addEventListener("click",()=>{
  const panel=$("#siteAiPanel");
  panel.hidden=!panel.hidden;
  $("#siteAiToggle").setAttribute("aria-expanded",String(!panel.hidden));
  if(!panel.hidden){
    updateSiteAiContext();
    $("#siteAiQuestion").focus();
  }
});
$("#siteAiClose").addEventListener("click",()=>{
  $("#siteAiPanel").hidden=true;
  $("#siteAiToggle").setAttribute("aria-expanded","false");
});
$("#siteAiForm").addEventListener("submit",async event=>{
  event.preventDefault();
  const question=$("#siteAiQuestion").value.trim();
  if(!question) return;
  if(!state.user){
    const message=document.createElement("div");
    message.className="site-ai-message assistant";
    message.textContent="Войдите в аккаунт, чтобы задать вопрос помощнику.";
    $("#siteAiMessages").replaceChildren(message);
    openAuth("login");
    return;
  }
  const messages=$("#siteAiMessages");
  const userMessage=document.createElement("div");
  userMessage.className="site-ai-message user";
  userMessage.textContent=question;
  const answer=document.createElement("div");
  answer.className="site-ai-message assistant";
  answer.textContent="Объясняю...";
  messages.replaceChildren(userMessage,answer);
  const submit=$("#siteAiSubmit");
  submit.disabled=true;
  $("#siteAiQuestion").value="";
  try{
    const data=await api("/api/ai",{method:"POST",body:JSON.stringify({question,context:getSiteAiContext()})});
    answer.textContent=data.answer;
  }catch(error){
    answer.textContent=error.message;
  }finally{
    submit.disabled=false;
    $("#siteAiQuestion").focus();
  }
});

window.addEventListener("hashchange",()=>{
  const [name,id]=location.hash.slice(1).split("/");
  route(name,id);
});

const recentViolations = new Map();
async function reportViolation(type){
  if(!state.proctoringCourse || !state.user) return;
  const key=type+":"+state.proctoringCourse;
  const now=Date.now();
  if(now-(recentViolations.get(key)||0)<2500) return;
  recentViolations.set(key,now);
  try{
    const result=await api("/api/proctoring/violation",{method:"POST",body:JSON.stringify({courseId:state.proctoringCourse,violation:type})});
    state.user.points=result.points;
    toast(`Зафиксировано нарушение: −1 балл. Баланс: ${result.points}`);
  }catch(err){toast("Не удалось сохранить событие прокторинга: "+err.message);}
}

document.addEventListener("visibilitychange",()=>{
  if(document.visibilityState==="hidden") reportViolation("tab_hidden");
});
document.addEventListener("copy",()=>reportViolation("copy"),true);
document.addEventListener("paste",()=>reportViolation("paste"),true);
document.addEventListener("cut",()=>reportViolation("cut"),true);

document.addEventListener("click",async e=>{
  const certificatesLogin=e.target.closest("#achievementsCertificatesLogin");
  if(certificatesLogin){openAuth("login");return;}
  const openCertificateButton=e.target.closest("[data-open-certificate]");
  if(openCertificateButton){
    const certificate=state.certificates.find(item=>item.id===Number(openCertificateButton.dataset.openCertificate));
    if(!certificate){toast("Сертификат не найден. Обновите страницу и попробуйте снова.");return;}
    openCertificate(certificate);
    return;
  }
  const openLesson=e.target.closest("[data-open-lesson]");
  if(openLesson){
    stopLessonRunner();
    const courseId=Number(openLesson.dataset.courseId), lessonId=Number(openLesson.dataset.openLesson);
    state.activeLesson={courseId,lessonId};
    renderCourse(courseId);
    requestAnimationFrame(()=>$("#lessonMaterial")?.scrollIntoView({behavior:"smooth",block:"start"}));
    return;
  }
  const closeLesson=e.target.closest("#closeLessonMaterial");
  if(closeLesson){
    stopLessonRunner();
    state.activeLesson=null;
    renderCourse(Number(closeLesson.dataset.courseId));
    return;
  }
  const quizChoice=e.target.closest("[data-lesson-quiz]");
  if(quizChoice){
    const courseId=Number(quizChoice.dataset.courseId);
    const lessonId=Number(quizChoice.dataset.lessonId);
    const material=getLessonMaterial(courseId,lessonId);
    const quizzes=material.quizzes||[material.quiz];
    const questionIndex=Number(quizChoice.dataset.quizQuestion)||0;
    const question=quizzes[questionIndex];
    if(!question) return;
    const feedback=$(`#lessonQuizFeedback-${questionIndex}`);
    const correct=Number(quizChoice.dataset.lessonQuiz)===question.correct;
    feedback.className=correct?"lesson-quiz-correct":"lesson-quiz-try-again";
    feedback.textContent=correct?`Верно! ${question.explanation}`:`Пока неверно. ${question.explanation}`;
    const answerKey=`${courseId}-${lessonId}`;
    const answers=state.lessonQuizAnswers[answerKey]||Array(quizzes.length).fill(false);
    answers[questionIndex]=correct;
    state.lessonQuizAnswers[answerKey]=answers;
    if(answers.length===quizzes.length&&answers.every(Boolean)&&!state.courses.find(item=>item.id===courseId)?.lessonChecks?.[lessonId]?.quizPassed){
      try{
        await recordLessonCheck(courseId,lessonId,"quiz");
        feedback.textContent+=" Тест сохранён.";
      }catch(error){
        feedback.textContent+=` Не удалось сохранить результат: ${error.message}`;
      }
    }
    return;
  }
  const proctor=e.target.closest("#toggleProctor");
  if(proctor){
    if(!state.user){openAuth("login");return;}
    const id=Number(proctor.dataset.courseId);
    if(state.proctoringCourse===id){
      state.proctoringCourse=null;
      toast("Прокторинг остановлен");
    }else{
      state.proctoringCourse=id;
      toast("Прокторинг включён. Уход со вкладки и события буфера обмена учитываются.");
    }
    renderCourse(id);
    return;
  }
  const complete=e.target.closest("[data-complete-lesson]");
  if(complete){
    if(!state.user){openAuth("login");return;}
    const courseId=Number(complete.dataset.courseId), lessonId=Number(complete.dataset.completeLesson);
    const course=state.courses.find(item=>item.id===courseId);
    const checks=course?.lessonChecks?.[lessonId]||{};
    if(!course?.completedLessons?.includes(lessonId)&&!(checks.practicePassed&&checks.quizPassed)){
      toast("Сначала выполните практику и правильно ответьте на все вопросы теста.");
      return;
    }
    const confidence=Number($("#confidence-"+lessonId).value);
    complete.disabled=true;
    try{
      const progress=await api("/api/lesson-complete",{method:"POST",body:JSON.stringify({courseId,lessonId,confidence})});
      state.user.points=progress.points;
      if(progress.certificate)state.certificates=[...state.certificates.filter(item=>item.courseId!==progress.certificate.courseId),progress.certificate];
      state.courses=await api("/api/courses");
      await refreshProgress();updateUser();renderCourse(courseId);
      toast(progress.certificate?"Курс завершён! Сертификат добавлен в раздел «Достижения».":"Урок и самооценка сохранены в профиле");
    }catch(err){complete.disabled=false;toast(err.message);}
    return;
  }
  const analysis=e.target.closest("[data-course-analysis]");
  if(analysis){
    const courseId=Number(analysis.dataset.courseAnalysis);
    const result=$(`#courseAnalysis-${courseId}`);
    analysis.disabled=true;analysis.textContent="Анализирую...";
    result.textContent="ИИ сопоставляет самооценки с темами курса и готовит конкретные шаги...";
    try{
      const data=await api("/api/course-analysis",{method:"POST",body:JSON.stringify({courseId})});
      result.textContent=data.analysis||"ИИ не вернул текст анализа.";
    }catch(err){result.textContent=err.message;}
    analysis.disabled=false;analysis.textContent="Повторить ИИ-анализ";
    return;
  }
  const remove=e.target.closest("[data-delete-course]");
  if(remove){
    const id=Number(remove.dataset.deleteCourse);
    const course=state.courses.find(c=>c.id===id);
    if(!confirm(`Убрать курс «${course?.title||""}»? Будут удалены связанные отметки прогресса учеников.`)) return;
    try{
      await api("/api/courses",{method:"POST",body:JSON.stringify({action:"delete",id})});
      state.courses=await api("/api/courses");
      renderAdmin();toast("Курс удалён");
    }catch(err){toast(err.message);}
  }
});

init();
