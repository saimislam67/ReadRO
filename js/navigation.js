(function(){
  const path=location.pathname;
  document.getElementById("navbar").innerHTML=`<header class="navbar"><a class="brand" href="/">Read<span>Ro</span></a><button class="menu-toggle" aria-label="Open menu" aria-expanded="false">☰</button><nav class="nav-links"><a href="/" ${path==="/"?'class="active"':''}>Home</a><a href="/pages/books.html" ${path.includes("books")?'class="active"':''}>Books</a><a href="/pages/manga.html" ${path.includes("manga")?'class="active"':''}>Manga</a><a href="/pages/discover.html" ${path.includes("discover")?'class="active"':''}>Discover</a><a href="/pages/search.html" ${path.includes("search")?'class="active"':''}>Search</a></nav></header>`;
  document.getElementById("footer").innerHTML=ReadRo.footer();
  const toggle=document.querySelector(".menu-toggle"),links=document.querySelector(".nav-links");
  toggle.addEventListener("click",()=>{const open=links.classList.toggle("open");toggle.setAttribute("aria-expanded",open);});
})();
