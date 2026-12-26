# Orbit

Orbit is a web page with buttons that are meant to be pressed with your eyes. A dot circles each button, and Orbit is designed to press the button whose dot your eyes follow. It uses an ordinary camera and needs no special equipment. It is not a brain interface.

**Orbit is a prototype, and nobody has tested it with real eyes yet.** The page published now is a test page, made to find out how well it works. Do not rely on it for anything that matters to anyone's safety.

## The link

<https://venkat-ncb.github.io/orbit/>

The link works once the site has been published (see "Switching GitHub Pages on, once" below).

## Privacy

The camera's picture stays in your browser. Each picture is turned into a few numbers about your eyes and head on your own device, and is then thrown away. Nothing is uploaded, recorded or stored. There are no analytics and no trackers.

The numbers from your measurements and runs are held in the page's memory and vanish when you close it. They leave the page only if you export them. The exports hold numbers and the note you typed, and never a picture.

GitHub hosts the page and, like any host, logs the IP address of every visitor. Orbit cannot see or change that. Your browser may remember that you allowed the camera, and it does so for every page at `venkat-ncb.github.io`, not for Orbit alone.

## Run it on Windows

You only need this if you want to run your own copy. To try Orbit, use the link above.

### 1. Install Node.js (once)

Node.js is the free program that builds and runs the page on your computer. Orbit needs version 22.12 or later.

1. Press the Windows key, type `cmd` and press Enter. A black window opens, called Command Prompt.
2. Type this line and press Enter:

   ```
   winget install OpenJS.NodeJS.LTS
   ```

   Answer yes to any questions. If Windows says it does not know `winget`, download the "Windows Installer (.msi)" for the LTS version from <https://nodejs.org> instead, open it and keep the suggested choices.
3. Close Command Prompt and open it again.
4. Type this and press Enter:

   ```
   node --version
   ```

   You should see `v` followed by a number, 22.12 or higher.

### 2. Get the code (once)

1. Open <https://github.com/Venkat-NCB/orbit>.
2. Click the green **Code** button, then **Download ZIP**.
3. In File Explorer, right-click the downloaded file and choose **Extract All**.
4. Open the extracted folder until you can see the file `package.json`.
5. Click the address bar at the top of File Explorer, type `cmd` and press Enter. Command Prompt opens in that folder.

### 3. Start Orbit

In that window, type these two commands, one at a time:

```
npm install
npm run dev
```

The first one downloads what Orbit is built from, and takes a few minutes the first time. The second one starts the page and shows an address. Open <http://localhost:5173/orbit/> in your browser. If the window shows a different address, open that one.

To stop, click the Command Prompt window and press Ctrl and C together. If Windows asks "Terminate batch job (Y/N)?", type `Y` and press Enter.

Next time, first open Command Prompt in the Orbit folder (step 5 above), then type `npm run dev`.

## Switching GitHub Pages on, once

Pages must be switched on before the first publish. The order is the repository first, then these three clicks, then the first publish.

1. Open the repository on github.com and click **Settings**.
2. In the left sidebar, under “Code, planning, and automation”, click **Pages**.
3. Under “Build and deployment”, open the **Source** list and choose **GitHub Actions**.

The repository must be public: GitHub's free plan publishes Pages only from public repositories.

After that, every change sent to the main branch publishes itself within minutes, as long as the tests pass. A publish that fails is run again from the repository's **Actions** tab with **Re-run all jobs**.

## Run the tests

If `npm run dev` is still running, stop it first with Ctrl and C, as above. Then, in Command Prompt in the Orbit folder, after `npm install`:

```
npm run typecheck
npm test
```

The browser tests open the built page in Chromium, Firefox and Playwright WebKit. The first command below downloads those three browsers, and is needed once. The last two build the site and check it for addresses it should not contain.

```
npx playwright install
npm run test:browser
npm run build
npm run scan
```

The browser tests use made-up signals and a still photograph, not a person. Passing them does not show that Orbit works for people.

On GitHub, the same checks run for every pull request and before every publish. The summary of each run lists, for each browser engine, how many tests passed, failed and were not run, and why.

## Credits and licences

The research that Orbit builds on, and the parts it is made from, are listed on the [Credits page](https://venkat-ncb.github.io/orbit/#credits).

The published page includes these parts from others:

| Part | Licence |
| --- | --- |
| MediaPipe Tasks Vision and the Face Landmarker model, by Google | Apache License 2.0 |
| React and React DOM, by Meta | MIT License |
| Atkinson Hyperlegible Next typeface, by the Braille Institute | SIL Open Font License 1.1 |

The licence texts are in [`public/licences/`](public/licences/). The photograph used by the tests is in the public domain, as [its notes](tests/browser/fixtures/README.md) record, and is never published.
