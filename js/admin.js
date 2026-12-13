(function(){
let csrf=sessionStorage.getItem("readro-csrf");
function escapeHtml(value){return String(value??"").replace(/[&<>"']/g,character=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[character]))}
async function api(path,options={}){options.headers={...(options.headers||{}),...(csrf?{"x-csrf-token":csrf}:{})};const r=await fetch(path,{...options,credentials:"same-origin"});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||"Request failed");return d}
window.ReadRoAdmin={api};
const login=document.getElementById("loginForm");
if(login)login.addEventListener("submit",async e=>{e.preventDefault();const form=new FormData(login);try{const d=await api("/api/admin/login",{method:"POST",headers:{"Content-Type":"application/json"},"body":JSON.stringify({username:form.get("username"),password:form.get("password")})});csrf=d.csrfToken;sessionStorage.setItem("readro-csrf",csrf);location.href="/admin/dashboard.html"}catch(error){document.getElementById("loginStatus").textContent=error.message}});
async function auth(){try{const session=await api("/api/admin/session");csrf=session.csrfToken;sessionStorage.setItem("readro-csrf",csrf);return true}catch(error){location.href="/admin/login.html";return false}}
if(location.pathname!=="/admin/login.html"){auth().then(ok=>{if(ok)return initialize(location.pathname)}).catch(showAdminError)}
function showAdminError(error){const target=document.getElementById("sourceStatus")||document.querySelector('[role="status"]');if(target)target.textContent=error.message||"The administrator request failed."}
async function initialize(path){
document.getElementById("logout")?.addEventListener("click",async e=>{e.preventDefault();try{await api("/api/admin/logout",{method:"POST"})}catch(error){showAdminError(error)}finally{sessionStorage.removeItem("readro-csrf");location.href="/admin/login.html"}});
if(path.includes("dashboard")){const d=await api("/api/admin/dashboard");document.getElementById("stats").innerHTML=[["Books",d.totalBooks],["Manga",d.totalManga],["Sources",d.totalSources],["Ratings",d.totalRatings],["Published books",d.publishedBooks],["Published manga",d.publishedManga]].map(x=>`<div class="stat-card"><strong>${x[1]}</strong>${x[0]}</div>`).join("");document.getElementById("logs").innerHTML=d.recentLogs?.length?`<table class="admin-table"><thead><tr><th>Source</th><th>Status</th><th>Started</th></tr></thead><tbody>${d.recentLogs.map(x=>`<tr><td>${escapeHtml(x.source_name||"Source")}</td><td>${escapeHtml(x.status)}</td><td>${new Date(x.started_at).toLocaleString()}</td></tr>`).join("")}</tbody></table>`:'<p>No synchronization activity yet.</p>'}
if(path.includes("/admin/sources"))await loadSourceDashboard();
if(path.includes("/admin/synchronization")){document.getElementById("runSync").addEventListener("click",async()=>{document.getElementById("syncStatus").textContent=JSON.stringify(await api("/api/admin/sync",{method:"POST"}),null,2)});const d=await api("/api/admin/sync-logs");document.getElementById("syncLogs").innerHTML=d.items?.length?`<table class="admin-table"><thead><tr><th>Source</th><th>Status</th><th>Fetched / discovered</th><th>Imported / added</th><th>Skipped</th><th>Errors</th></tr></thead><tbody>${d.items.map(x=>`<tr><td>${escapeHtml(x.source_name||"")}</td><td>${escapeHtml(x.status)}</td><td>${x.discovered||0}</td><td>${x.added||0}</td><td>${x.skipped||0}</td><td>${escapeHtml(x.error_details||"-")}</td></tr>`).join("")}</tbody></table>`:"<p>No logs yet.</p>"}
if(path.includes("/admin/books.html"))await loadBookList();
if(path.includes("/admin/book-details.html"))await loadBookDetails();
if(path.includes("/admin/manga.html"))await loadAdminMangaList();
if(path.includes("/admin/add-book.html")){const form=document.getElementById("addBook");form.addEventListener("submit",async e=>{e.preventDefault();const data=Object.fromEntries(new FormData(form));data.published=data.published==="on";data.publication_year=data.publication_year?Number(data.publication_year):null;data.external_reading_url=data.external_reading_url?.trim()||null;try{await api("/api/admin/books",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});document.getElementById("addStatus").textContent="Book saved.";form.reset()}catch(error){document.getElementById("addStatus").textContent=error.message}})}
if(path.includes("/admin/add-manga.html")){const form=document.getElementById("addManga");form.addEventListener("submit",async e=>{e.preventDefault();const data=Object.fromEntries(new FormData(form));data.published=data.published==="on";data.external_reading_url=data.external_reading_url?.trim()||null;try{await api("/api/admin/manga",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});document.getElementById("addStatus").textContent="Manga saved.";form.reset()}catch(error){document.getElementById("addStatus").textContent=error.message}})}
if(path.includes("/admin/ratings.html")){const d=await api("/api/admin/ratings");document.getElementById("ratingList").innerHTML=d.items?.length?`<table class="admin-table"><thead><tr><th>Content</th><th>Rating</th><th>Date</th><th>Action</th></tr></thead><tbody>${d.items.map(x=>`<tr><td>${x.content_type}</td><td>${x.rating}</td><td>${new Date(x.created_at).toLocaleString()}</td><td><button data-rating="${x.id}">Remove</button></td></tr>`).join("")}</tbody></table>`:"<p>No ratings yet.</p>";document.querySelectorAll("[data-rating]").forEach(b=>b.addEventListener("click",async()=>{await api(`/api/admin/ratings/${b.dataset.rating}`,{method:"DELETE"});b.closest("tr").remove()}))}
if(path.includes("/admin/settings.html")){const d=await api("/api/admin/settings");for(const [key,value] of Object.entries(d)){const field=document.querySelector(`[name="${key}"]`);if(!field)continue;if(field.type==="checkbox")field.checked=Boolean(value);else field.value=value||""}document.getElementById("settingsForm").addEventListener("submit",async e=>{e.preventDefault();const data=Object.fromEntries(new FormData(e.currentTarget));data.maintenance_mode=data.maintenance_mode==="on";try{await api("/api/admin/settings",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});document.getElementById("settingsStatus").textContent="Settings saved."}catch(error){document.getElementById("settingsStatus").textContent=error.message}})}
}
async function loadBookList(){
const container=document.getElementById("bookList");
container.textContent="Loading books...";
container.setAttribute("role","status");
try{
  const data=await api("/api/admin/books");
  if(!data.items?.length){container.textContent="No books have been added.";return}
  container.removeAttribute("role");
  container.innerHTML=`<p id="bookListStatus" role="status"></p><table class="admin-table"><thead><tr><th>Cover</th><th>Title</th><th>Publication status</th><th>Action</th></tr></thead><tbody>${data.items.map(book=>`<tr><td><img class="admin-cover-image cover-image" src="${escapeHtml(ReadRo.cover(book))}" alt="${escapeHtml(book.title||"Book")} cover" loading="lazy"></td><td><a class="book-list-title" href="/admin/book-details.html?id=${encodeURIComponent(book.id)}">${escapeHtml(book.title||"Not available")}</a></td><td><span class="book-publication-status">${book.published?"Published":"Unpublished"}</span></td><td><button type="button" class="book-publication-toggle" data-book-id="${escapeHtml(book.id)}" data-next-published="${String(!book.published)}">${book.published?"Unpublish":"Publish"}</button></td></tr>`).join("")}</tbody></table>`;
  container.querySelectorAll(".book-publication-toggle").forEach(button=>button.addEventListener("click",async()=>{
    const bookId=button.dataset.bookId;
    const publish=button.dataset.nextPublished==="true";
    const title=button.closest("tr").querySelector(".book-list-title").textContent;
    const action=publish?"Publish":"Unpublish";
    const visibility=publish?"It will be visible on the public site.":"It will be hidden from the public site.";
    if(!window.confirm(`${action} "${title}"? ${visibility}`))return;
    button.disabled=true;
    const status=container.querySelector("#bookListStatus");
    status.textContent=`${action}ing "${title}"...`;
    try{
      const result=await api(`/api/admin/books/${encodeURIComponent(bookId)}/publication`,{
        method:"PATCH",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({published:publish})
      });
      await loadBookList();
      container.querySelector("#bookListStatus").textContent=`"${title}" is now ${result.published?"Published":"Unpublished"}.`;
    }catch(error){
      status.textContent=`Could not ${action.toLowerCase()} "${title}": ${error.message}`;
      button.disabled=false;
    }
  }));
}catch(error){
  container.textContent=`Could not load books: ${error.message}`;
  container.setAttribute("role","alert");
}
}
async function loadAdminMangaList(){
const container=document.getElementById("mangaList");
container.textContent="Loading manga...";
container.setAttribute("role","status");
try{
  const data=await api("/api/admin/manga");
  if(!data.items?.length){container.textContent="No manga has been added.";return}
  container.removeAttribute("role");
  container.innerHTML=`<table class="admin-table"><thead><tr><th>Cover</th><th>Title</th><th>External reading link</th><th>Status</th></tr></thead><tbody>${data.items.map(item=>{const reading=ReadRo.readingLink(item.external_reading_url,"manga");return `<tr><td><img class="admin-cover-image cover-image" src="${escapeHtml(ReadRo.cover(item))}" alt="${escapeHtml(item.title||"Manga")} cover" loading="lazy"></td><td>${escapeHtml(item.title||"Not available")}</td><td><form class="manga-reading-form" data-id="${escapeHtml(item.id)}"><input name="external_reading_url" type="url" aria-label="Official reading URL for ${escapeHtml(item.title||"manga")}" placeholder="MANGA Plus URL" value="${escapeHtml(reading?.url||"")}"><button type="submit">Save link</button><span class="manga-reading-status" role="status"></span></form></td><td>${item.published?"Published":"Unpublished"}</td></tr>`}).join("")}</tbody></table>`;
  container.querySelectorAll(".manga-reading-form").forEach(form=>form.addEventListener("submit",async event=>{
    event.preventDefault();
    const input=form.elements.external_reading_url;
    const status=form.querySelector(".manga-reading-status");
    const reading=ReadRo.readingLink(input.value,"manga");
    if(input.value.trim()&&!reading){status.textContent="Use an official MANGA Plus title or viewer URL.";return}
    status.textContent="Saving...";
    try{
      await api(`/api/admin/manga/${encodeURIComponent(form.dataset.id)}`,{
        method:"PATCH",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({external_reading_url:reading?.url||null})
      });
      status.textContent=reading?`Saved: ${reading.provider}`:"Reading link removed.";
    }catch(error){status.textContent=`Could not save reading link: ${error.message}`}
  }));
}catch(error){
  container.textContent=`Could not load manga: ${error.message}`;
  container.setAttribute("role","alert");
}
}
function displayBookValue(value){
  if(value===null||value===undefined||String(value).trim()==="")return "Not available";
  return String(value);
}
function safeBookUrl(value){
  if(value===null||value===undefined||String(value).trim()==="")return null;
  try{
    const url=new URL(String(value),location.origin);
    return url.protocol==="https:"?url.href:null;
  }catch{return null}
}
function renderBookDetails(book){
  const setValue=(id,value)=>{document.getElementById(id).textContent=displayBookValue(value)};
  setValue("bookDetailTitle",book.title);
  setValue("bookTitleValue",book.title);
  setValue("bookAuthorValue",book.author);
  setValue("bookDescriptionValue",book.description);
  setValue("bookIsbnValue",book.isbn);
  setValue("bookPublisherValue",book.publisher);
  setValue("bookYearValue",book.publication_year);
  setValue("bookLanguageValue",book.language);
  setValue("bookGenreValue",book.genre);
  setValue("bookSourceValue",book.source_name);
  const status=typeof book.published==="boolean"?(book.published?"Published":"Unpublished"):"Not available";
  setValue("bookStatusValue",status);
  setValue("bookPublicationStatus",status);
  const sourceUrl=document.getElementById("bookSourceUrlValue");
  sourceUrl.replaceChildren();
  const sourceUrlText=displayBookValue(book.source_url);
  const safeSourceUrl=safeBookUrl(book.source_url);
  if(safeSourceUrl){
    const link=document.createElement("a");
    link.href=safeSourceUrl;
    link.target="_blank";
    link.rel="noopener noreferrer";
    link.referrerPolicy="no-referrer";
    link.textContent=sourceUrlText;
    sourceUrl.appendChild(link);
  }else sourceUrl.textContent=sourceUrlText;

  const readingUrl=document.getElementById("bookReadingUrlValue");
  readingUrl.replaceChildren();
  const readingLink=ReadRo.readingLink(book.external_reading_url,"book",book.external_reading_mode);
  if(readingLink){
    const link=document.createElement("a");
    link.href=readingLink.url;
    link.target="_blank";
    link.rel="noopener noreferrer";
    link.referrerPolicy="no-referrer";
    link.textContent=`${readingLink.action} at ${readingLink.provider}`;
    readingUrl.appendChild(link);
  }else readingUrl.textContent="Reading link unavailable";

  const cover=document.getElementById("bookDetailCover");
  cover.replaceChildren();
  const coverUrl=ReadRo.cover(book);
  if(coverUrl){
    const image=document.createElement("img");
    image.className="cover-image";
    image.src=coverUrl;
    image.alt=`Cover of ${displayBookValue(book.title)}`;
    image.loading="lazy";
    image.referrerPolicy="no-referrer";
    image.addEventListener("error",()=>{cover.replaceChildren(document.createTextNode("Not available"))},{once:true});
    cover.appendChild(image);
  }else cover.textContent="Not available";
}
function renderBookReadingSources(book){
  const container=document.getElementById("bookReadingSources");
  container.replaceChildren();
  const sources=book.reading_sources||[];
  if(!sources.length){
    container.textContent="No verified or pending reading sources are saved for this book.";
    return;
  }
  for(const source of sources){
    const card=document.createElement("article");
    card.className="book-reading-source";
    const summary=document.createElement("p");
    summary.textContent=`${source.provider_name||source.provider||"Unknown provider"} · ${source.access_type||"unknown access"} · ${source.verification_status||"unverified"} · ${source.match_type||"unknown match"} · ${source.source_origin||"unknown source"}`;
    card.appendChild(summary);
    const link=ReadRo.readingLink(source.url,"book",source.access_type==="online"?"full":null);
    if(link){
      const anchor=document.createElement("a");
      anchor.href=link.url;
      anchor.target="_blank";
      anchor.rel="noopener noreferrer";
      anchor.referrerPolicy="no-referrer";
      anchor.textContent=link.url;
      card.appendChild(anchor);
    }else{
      const url=document.createElement("p");
      url.textContent=source.url||"URL unavailable";
      card.appendChild(url);
    }
    if(source.id){
      const actions=document.createElement("div");
      actions.className="book-reading-source-actions";
      for(const [status,label] of [["unverified","Mark unverified"],["invalid","Mark invalid"],["outdated","Mark outdated"]]){
        if(source.verification_status===status)continue;
        const button=document.createElement("button");
        button.type="button";
        button.textContent=label;
        button.addEventListener("click",async()=>{
          const state=document.getElementById("bookReadingSourcesStatus");
          state.textContent=`Updating source status...`;
          try{
            await api(`/api/admin/books/${encodeURIComponent(book.id)}/reading-sources/${encodeURIComponent(source.id)}`,{
              method:"PATCH",
              headers:{"Content-Type":"application/json"},
              body:JSON.stringify({verification_status:status})
            });
            await loadBookDetails();
          }catch(error){state.textContent=`Could not update source: ${error.message}`}
        });
        actions.appendChild(button);
      }
      const remove=document.createElement("button");
      remove.type="button";
      remove.textContent="Remove source";
      remove.addEventListener("click",async()=>{
        if(!window.confirm("Remove this reading source from the book?"))return;
        const state=document.getElementById("bookReadingSourcesStatus");
        state.textContent="Removing reading source...";
        try{
          await api(`/api/admin/books/${encodeURIComponent(book.id)}/reading-sources/${encodeURIComponent(source.id)}`,{method:"DELETE"});
          await loadBookDetails();
        }catch(error){state.textContent=`Could not remove source: ${error.message}`}
      });
      actions.appendChild(remove);
      card.appendChild(actions);
    }
    container.appendChild(card);
  }
}
async function loadBookDetails(){
const state=document.getElementById("bookDetailState");
const details=document.getElementById("bookDetails");
const editButton=document.getElementById("editBookButton");
const form=document.getElementById("editBookForm");
const bookId=new URLSearchParams(location.search).get("id");
if(!bookId){state.textContent="Book ID is missing.";state.dataset.state="error";return}
state.textContent="Loading book details...";
try{
  const response=await api(`/api/admin/books/${encodeURIComponent(bookId)}`);
  const book=response.item;
  if(!book)throw new Error("Book not found");
  renderBookDetails(book);
  renderBookReadingSources(book);
  details.hidden=false;
  form.hidden=true;
  editButton.hidden=false;
  editButton.onclick=()=>{
    for(const field of form.elements){
      if(field.name)field.value=book[field.name]??"";
    }
    document.getElementById("bookEditStatus").textContent="";
    details.hidden=true;
    form.hidden=false;
    editButton.hidden=true;
  };
  document.getElementById("cancelBookEdit").onclick=()=>{
    form.hidden=true;
    details.hidden=false;
    editButton.hidden=false;
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    if(!form.reportValidity())return;
    const values=new FormData(form);
    const patch={};
    for(const name of ["title","author","description","cover_url","genre","language","publisher","isbn","source_url","external_reading_url"]){
      const value=String(values.get(name)||"").trim();
      patch[name]=value||null;
    }
    const year=String(values.get("publication_year")||"").trim();
    patch.publication_year=year?Number(year):null;
    const editStatus=document.getElementById("bookEditStatus");
    editStatus.textContent="Saving book details...";
    try{
      const saved=await api(`/api/admin/books/${encodeURIComponent(book.id)}`,{
        method:"PATCH",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify(patch)
      });
      Object.assign(book,saved);
      renderBookDetails(book);
      form.hidden=true;
      details.hidden=false;
      editButton.hidden=false;
      await loadBookDetails();
      state.textContent="Book details saved.";
      state.dataset.state="success";
    }catch(error){
      editStatus.textContent=`Could not save book details: ${error.message}`;
      editStatus.dataset.state="error";
    }
  };
  state.textContent="";
  const discoverButton=document.getElementById("discoverBookReadingSources");
  discoverButton.onclick=async()=>{
    const discoveryStatus=document.getElementById("bookReadingSourcesStatus");
    discoveryStatus.textContent="Searching supported reading providers...";
    discoverButton.disabled=true;
    try{
      const result=await api(`/api/admin/books/${encodeURIComponent(book.id)}/reading-sources/discover`,{method:"POST"});
      await loadBookDetails();
      discoveryStatus.textContent=`Added ${result.added||0} verified source(s).${result.failures?.length?` Provider search failures: ${result.failures.map(failure=>`${failure.provider}: ${failure.message}`).join("; ")}`:""}`;
    }catch(error){discoveryStatus.textContent=`Could not search reading sources: ${error.message}`}
    finally{discoverButton.disabled=false}
  };
}catch(error){
  state.textContent=`Could not load book details: ${error.message}`;
  state.dataset.state="error";
  editButton.hidden=true;
}
}
async function loadSourceDashboard(){
const container=document.getElementById("sourceList"),status=document.getElementById("sourceStatus");
container.textContent="Loading provider integrations...";
const data=await api("/api/admin/sources");
container.replaceChildren();
for(const source of data.items||[]){
  const card=document.createElement("section");card.className="source-card";
  const heading=document.createElement("h2");heading.textContent=source.name;card.appendChild(heading);
  const state=document.createElement("p");state.className="source-state";state.textContent=`${source.provider_type} · ${source.connection_status} · ${source.enabled?"Enabled":"Disabled"}`;card.appendChild(state);
  const details=document.createElement("p");
  details.textContent=`${source.metadata_only?"Metadata and links only":"Catalogue"} · Imported ${source.imported_count} · Last successful sync ${source.last_sync_at?new Date(source.last_sync_at).toLocaleString():"Never"}`;
  card.appendChild(details);
  if(source.configuration_note){const note=document.createElement("p");note.textContent=source.configuration_note;card.appendChild(note)}
  if(source.last_sync_result){const result=source.last_sync_result;const line=document.createElement("p");line.textContent=`Last result: ${result.status}; discovered ${result.discovered}, added ${result.added}, updated ${result.updated}, duplicates ${result.duplicates}, skipped ${result.skipped}, failed ${result.failed}`;card.appendChild(line)}
  if(source.error_details){const error=document.createElement("p");error.className="source-error";error.textContent=`Last error: ${source.error_details}`;card.appendChild(error)}
  const controls=document.createElement("div");controls.className="source-controls";
  const enabledLabel=document.createElement("label"),enabled=document.createElement("input");enabled.type="checkbox";enabled.checked=source.enabled;const openLibraryTestEligible=source.slug==="open-library"&&source.configured;enabled.disabled=(!source.configured||(source.connection_status==="migration-required"&&!openLibraryTestEligible)||source.connection_status==="link-only")&&!source.enabled;enabledLabel.append(enabled,document.createTextNode(source.connection_status==="migration-required"&&openLibraryTestEligible?" Enable test sync":" Enable sync"));controls.appendChild(enabledLabel);
  const testButton=document.createElement("button");testButton.type="button";testButton.textContent=source.connection_status==="link-only"?"Link mode":"Test connection";controls.appendChild(testButton);
  const syncButton=document.createElement("button");syncButton.type="button";syncButton.textContent="Sync now";syncButton.disabled=!source.can_sync||!source.enabled;controls.appendChild(syncButton);
  if(source.slug==="open-library"){const testSyncButton=document.createElement("button");testSyncButton.type="button";testSyncButton.textContent="Test sync (max 5)";testSyncButton.disabled=!source.configured||!source.enabled;controls.appendChild(testSyncButton);testSyncButton.addEventListener("click",async()=>{if(!window.confirm("Fetch and import at most five Open Library metadata records? Other providers must be disabled. Existing records will not be overwritten."))return;status.textContent="Running controlled Open Library test sync...";testSyncButton.disabled=true;try{const result=await api("/api/admin/sources/open-library/test-sync",{method:"POST"});status.textContent=`Open Library test sync: fetched ${result.fetched||0}, imported ${result.imported||0}, skipped ${result.skipped||0}, errors ${result.failed||0}.${result.error_details?` ${result.error_details}`:""}`;await loadSourceDashboard()}catch(error){status.textContent=error.message}finally{testSyncButton.disabled=false}})}
  if(source.slug==="gutenberg"){
    const testSyncButton=document.createElement("button");
    testSyncButton.type="button";
    testSyncButton.textContent="Test Gutenberg Sync";
    testSyncButton.disabled=!source.configured;
    controls.appendChild(testSyncButton);
    testSyncButton.addEventListener("click",async()=>{
      if(!window.confirm("Fetch at most five Project Gutenberg books? This runs no other provider, preserves valid manual links and publication statuses, and keeps new books unpublished."))return;
      status.textContent="Running Project Gutenberg test sync...";
      testSyncButton.disabled=true;
      try{
        const result=await api("/api/admin/sources/gutenberg/test-sync",{method:"POST"});
        status.textContent=`Project Gutenberg test sync: Imported ${result.imported||0}; Updated ${result.updated||0}; Duplicates ${result.duplicates||0}; Skipped ${result.skipped||0}; Reading links detected ${result.reading_links_detected||0}.${result.error_details?` ${result.error_details}`:""}`;
        await loadSourceDashboard();
      }catch(error){status.textContent=error.message}
      finally{testSyncButton.disabled=false}
    });
  }
  card.appendChild(controls);container.appendChild(card);
  if(source.integration_mode==="publisher-links-only"){
    const form=document.createElement("form");form.className="source-link-form";
    const title=document.createElement("input");title.name="title";title.required=true;title.maxLength=500;title.placeholder="Manga title";title.setAttribute("aria-label","Manga title");
    const url=document.createElement("input");url.name="url";url.type="url";url.required=true;url.placeholder="Official MANGA Plus title or viewer URL";url.setAttribute("aria-label","Official MANGA Plus URL");
    const add=document.createElement("button");add.type="submit";add.textContent="Add official link";
    form.append(title,url,add);card.appendChild(form);
    form.addEventListener("submit",async event=>{event.preventDefault();status.textContent="Saving official publisher link...";try{await api("/api/admin/sources/mangaplus/links",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({title:title.value,url:url.value})});status.textContent="Official MANGA Plus link saved.";form.reset()}catch(error){status.textContent=error.message}});
  }
  enabled.addEventListener("change",()=>saveSourceSettings(source.slug,{enabled:enabled.checked},status));
  testButton.addEventListener("click",async()=>{status.textContent=`Testing ${source.name}...`;try{const result=await api(`/api/admin/sources/${encodeURIComponent(source.slug)}/test`,{method:"POST"});state.textContent=`${source.provider_type} · ${result.status} · ${source.enabled?"Enabled":"Disabled"}`;status.textContent=result.ok?`${source.name}: ${result.message||result.status}`:`${source.name}: ${result.error||result.status}`}catch(error){const testStatus=source.configured?"unavailable":"configuration-required";state.textContent=`${source.provider_type} · ${testStatus} · ${source.enabled?"Enabled":"Disabled"}`;status.textContent=error.message}});
  syncButton.addEventListener("click",async()=>{status.textContent=`Synchronizing ${source.name}...`;try{const result=await api(`/api/admin/sources/${encodeURIComponent(source.slug)}/sync`,{method:"POST"});status.textContent=result.status==="completed"?`${source.name}: imported ${result.added||0}, updated ${result.updated||0}, skipped ${result.skipped||0}.`:result.error_details||`${source.name}: ${result.status}`}catch(error){status.textContent=error.message}});
}
}
async function saveSourceSettings(slug,settings,status){try{await api(`/api/admin/sources/${encodeURIComponent(slug)}`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(settings)});status.textContent="Provider settings saved.";await loadSourceDashboard()}catch(error){status.textContent=error.message;await loadSourceDashboard()}}
})();
