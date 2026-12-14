const express = require("express");
const morgan = require("morgan");
const cookieParser = require("cookie-parser");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const app = express();
app.use(express.json());
app.use(morgan("dev"));
if (!process.env.SESSION_SECRET) {
  throw new Error("SESSION_SECRET must be set");
}
app.use(cookieParser(process.env.SESSION_SECRET));

const SLACK_ID = /^[UW][A-Z0-9]+$/;

function sessionUid(req) {
  const uid = req.signedCookies.uid;
  return typeof uid === "string" && SLACK_ID.test(uid) ? uid : null;
}

const port = process.env.PORT || 3000;
const redirect_uri =
  process.env.NODE_ENV === "production"
    ? process.env.PRODUCTION_REDIRECT_URL + "/auth/slack"
    : `http://localhost:${port}/auth/slack`;

// express.static is ignored on Vercel
function serveDir(root) {
  return (req, res, next) => {
    let rel = decodeURIComponent(req.path);
    if (rel.includes("\0")) {
      res.status(400).end();
      return;
    }
    rel = rel.replace(/^\/+/, "");
    const filePath = path.resolve(root, rel);
    if (filePath !== root && !filePath.startsWith(root + path.sep)) {
      res.status(400).end();
      return;
    }
    let target = filePath;
    try {
      if (fs.statSync(target).isDirectory()) target = path.join(target, "index.html");
      if (!fs.statSync(target).isFile()) {
        next();
        return;
      }
    } catch {
      next();
      return;
    }
    res.sendFile(target);
  };
}

app.use("/assets", serveDir(path.join(__dirname, "assets")));
app.use("/learn", serveDir(path.join(__dirname, "learn")));
app.get("/", (req, res) => {
  res.sendFile(__dirname + "/index.html");
});
app.get("/index.css", (req, res) => {
  res.sendFile(__dirname + "/index.css");
});
app.get("/style.css", (req, res) => {
  res.sendFile(__dirname + "/style.css");
});
app.get("/attribution.js", (req, res) => {
  res.sendFile(__dirname + "/attribution.js");
});
app.get("/index.js", (req, res) => {
  res.sendFile(__dirname + "/index.js");
});
app.get("/favicon.svg", (req, res) => {
  res.sendFile(__dirname + "/favicon.svg");
});

app.get("/auth", (req, res) => {
  res.json({ auth: !!sessionUid(req) });
});

const oauthStateCookie = {
  signed: true,
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax",
  path: "/auth",
};

app.get("/auth/begin", (req, res) => {
  const state = crypto.randomBytes(32).toString("hex");
  res.cookie("oauth_state", state, { ...oauthStateCookie, maxAge: 1000 * 60 * 10 });
  const oauth_url = new URL("https://hackclub.slack.com/oauth")
  oauth_url.searchParams.set("client_id", process.env.CLIENT_ID)
  oauth_url.searchParams.set("scope", "")
  oauth_url.searchParams.set("user_scope", "openid")
  oauth_url.searchParams.set("granular_bot_scope", "1")
  oauth_url.searchParams.set("redirect_uri", redirect_uri)
  oauth_url.searchParams.set("state", state)
  res.redirect(oauth_url.toString());
});

app.get("/auth/slack", async (req, res) => {
  res.cookie("title", "GeeksforGeeks");
  const expected = req.signedCookies.oauth_state;
  const received = req.query.state;
  res.clearCookie("oauth_state", oauthStateCookie);
  if (
    typeof expected !== "string" ||
    typeof received !== "string" ||
    expected.length !== received.length ||
    !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(received)) ||
    typeof req.query.code !== "string"
  ) {
    res.status(400).send("Login expired or was not started here. Please try signing in again.");
    return;
  }
  const slackOauthUrl = new URL("https://slack.com/api/oauth.v2.access");
  slackOauthUrl.searchParams.set("code", req.query.code);
  slackOauthUrl.searchParams.set("client_id", process.env.CLIENT_ID);
  slackOauthUrl.searchParams.set("client_secret", process.env.CLIENT_SECRET);
  slackOauthUrl.searchParams.set("redirect_uri", redirect_uri);
  const result = await fetch(slackOauthUrl.toString(), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
  }).then((r) => r.json());
  if (result.ok && result.authed_user?.access_token) {
    res.cookie("uid", result.authed_user.id, {
      signed: true,
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      // sameSite: 'lax',
      maxAge: 1000 * 60 * 60 * 24 * 30, // 30 days
    });
    // Make internal request to /scrap
    // await fetch(`${redirect_url}/scrap`, {
    //   method: 'POST',
    //   headers: {
    //     'Content-Type': 'application/json',
    //     'Cookie': `uid=${result.authed_user.id}`
    //   },
    //   body: JSON.stringify({
    //     task: 'Login',
    //     text_entry: '-'
    //   })
    // });
  }
  res.redirect("/");
});

app.post("/scrap", async (req, res) => {
  const uid = sessionUid(req);
  if (!uid) {
    res.status(401).json({ success: false, lost_id: true });
    return;
  }
  // ...
  const task = req.body.task;
  const text_entry = req.body.text_entry;
  const R = await fetch(
    `https://api.airtable.com/v0/${process.env.AIRTABLE_BASE_ID}/${process.env.AIRTABLE_SCRAPS_TABLE_ID}`,
    {
      headers: {
        Authorization: `Bearer ${process.env.AIRTABLE_PAT}`,
        "Content-Type": "application/json",
      },
      // method: 'PATCH',
      method: "POST",
      body: JSON.stringify({
        // performUpsert: { fieldsToMergeOn: ['Slack ID'] },
        records: [
          {
            fields: {
              "Slack ID": uid,
              Task: task,
              "Text Entry": text_entry,
            },
          },
        ],
      }),
    }
  ).then((R) => R.json());
  console.log(R);
  if (R.error) {
    res.status(500).json({ success: false });
  } else {
    res.status(200).json({ success: true });
  }
});

app.get("/scraps", async (req, res) => {
  const uid = sessionUid(req);
  if (!uid) {
    res.status(401).json({ success: false });
    return;
  }
  const R = await fetch(
    `https://api.airtable.com/v0/${process.env.AIRTABLE_BASE_ID}/Scraps?fields%5B%5D=Task&filterByFormula=%7BSlack+ID%7D%3D%22${uid}%22`,
    {
      headers: {
        Authorization: `Bearer ${process.env.AIRTABLE_PAT}`,
        "Content-Type": "application/json",
      },
      method: "GET",
    }
  ).then((R) => R.json());
  console.log(R);
  if (R.error) {
    res.status(500).json({ success: false });
  } else {
    res.status(200).json({ success: true, ...R });
  }
});

app.get("/auth/logout", (req, res) => {
  res.cookie("uid", "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    // sameSite: 'lax',
    expires: new Date(0),
  });
  res.redirect("/");
});

app.listen(port, () => {
  console.log(`Server is running at http://localhost:${port}`);
});
