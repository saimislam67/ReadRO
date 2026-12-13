(async function(){
  const hero=document.getElementById("heroSearch");
  hero.addEventListener("submit",(event)=>{event.preventEvent?.();event.preventDefault();const q=new FormData(hero).get("q");location.href=`/pages/search.html?q=${encodeURIComponent(q||"")}`});
  try{
    const data=await ReadRo.api("/api/discover");
    renderCards("featuredBooks",data.trendingBooks||[], "book");
    renderCards("featuredManga",data.trendingManga||[], "manga");
    renderCards("recentContent",[...(data.recentlyAdded||[])].slice(0,8), "mixed");
  }catch(error){document.querySelectorAll(".card-grid,.manga-grid").forEach(el=>el.innerHTML=`<div class="error-state">${ReadRo.escape(error.message)}</div>`)}
})();
function renderCards(id,items,type){
  const el=document.getElementById(id);if(!el)return;
  if(!items.length){el.innerHTML='<div class="empty-state">No catalogue entries are available yet. Add or synchronize permitted content from the administrator dashboard.</div>';return}
  el.innerHTML=items.map(item=>{
    const kind=type==="manga"||(type==="mixed"&&item.genre && item.type)? "manga":"book";
    const url=kind==="manga"?`/pages/manga-details.html?id=${encodeURIComponent(item.id||item.slug)}`:`/pages/book-details.html?id=${encodeURIComponent(item.id||item.slug)}`;
    return kind==="manga"?`<a class="manga-card" href="${url}"><img class="cover-image" src="${ReadRo.escape(ReadRo.cover(item))}" alt="${ReadRo.escape(item.title)} cover" loading="lazy"><h3>${ReadRo.escape(item.title)}</h3><p>${ReadRo.escape(item.status||item.type||"Manga")}</p></a>`:`<a class="card book-card" href="${url}"><div class="cover-wrap"><img class="cover-image" src="${ReadRo.escape(ReadRo.cover(item))}" alt="${ReadRo.escape(item.title)} cover" loading="lazy"></div><h3>${ReadRo.escape(item.title)}</h3><p>${ReadRo.escape(item.author||"Unknown author")}</p><div class="book-meta"><span>${ReadRo.escape(item.genre||"General")}</span><span>★ ${Number(item.average_rating||0).toFixed(1)}</span></div></a>`;
  }).join("");
}
