window.addEventListener("load", () => {

  /* ========= INTRO: bay lên mượt ========= */
  document.querySelectorAll(".intro").forEach((el, i) => {
    el.animate(
      [
        {
          opacity: 0,
          transform: "translateY(60px)"
        },
        {
          opacity: 1,
          transform: "translateY(0)"
        }
      ],
      {
        duration: 1200,                 // dài hơn → mượt
        delay: i * 120,                 // so le nhẹ
        easing: "cubic-bezier(0.22, 1, 0.36, 1)", // easeOutQuint
        fill: "forwards"
      }
    );
  });

  /* ========= FLOATING: rất nhẹ ========= */
  document.querySelectorAll(".float").forEach((el, i) => {
    el.animate(
      [
        { transform: "translateY(0px)" },
        { transform: "translateY(-8px)" },
        { transform: "translateY(0px)" }
      ],
      {
        duration: 4000 + i * 300,   // chậm → không mệt mắt
        iterations: Infinity,
        easing: "ease-in-out"
      }
    );
  });

});
