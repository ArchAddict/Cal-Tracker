# Cal Tracker

A mobile-friendly web app (PWA) for tracking calories, protein, carbs and fiber.

- **Look it up online:** type a dish or recipe (or paste a recipe link) and the number of servings. Claude searches the web, fills in the four numbers and lists its sources, and you check them before saving.
- **Add manually:** food name, meal, and the four numbers.
- **Snap a meal:** take a photo and Claude estimates each food's portion and nutrition. You can edit the numbers before adding them.
- **Daily goals** with progress bars, and a **7-day history** chart and table.
- Data stays in your browser (localStorage). Export and import it as JSON from Settings.

## Run it

It's static files with no build step. Serve the folder over HTTP (the camera and service worker need `http://localhost` or HTTPS):

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. On a phone, host it on HTTPS (for example GitHub Pages) and use "Add to Home Screen".

## Web lookup and photo recognition

Both use Claude. Web lookup uses Claude's web search and web fetch tools, which must be turned on for your Anthropic organization. In Settings, paste an Anthropic API key from console.anthropic.com. It's stored only in your browser and sent only to the Anthropic API. Photos are resized to 1024 px before upload. The Claude SDK is bundled in `vendor/anthropic-sdk.js` (v1.17.0), so nothing loads from outside sites. Calls use `claude-opus-5-5`, return structured JSON, and are billed to your key. The numbers are estimates.
