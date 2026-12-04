# jgoler.github.io

Source for my personal website. Static HTML, CSS and a little JavaScript, no build step.

- `index.html` — all page content
- `stylesheet.css` — design tokens at the top, then layout
- `images/` — profile photo, paper teasers
- `robot.js`, `dog.js`, `arm.js` — the animated 3D robots (humanoid in the header, dog
  above Publications, arm on the footer rule)
- `stage.js` — the 3D setup those four share
- `models/` — the robot models, their licenses, and `build_robot.py`, the Blender script
  that made them from [MuJoCo Menagerie](https://github.com/google-deepmind/mujoco_menagerie)
- `data/` — CV and bio

## Adding a publication

Copy the commented `<article class="pub">` template inside the Publications section
of `index.html`, fill it in, and place it above the existing entries so the list stays
reverse-chronological.

Teasers can be an `<img>` or a muted looping `<video>`. Keep them around 640px wide
and under ~1 MB so the page stays fast.

## Local preview

```
./preview.sh
```

Serves the folder at http://localhost:8000 and opens it in the browser. Nothing is
deployed until you `git push`.

Layout originally adapted from [Jon Barron's website](https://github.com/jonbarron/jonbarron_website).
