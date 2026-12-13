# Social publishing setup

Actus can publish scheduled posts to LinkedIn and Facebook. This guide shows how to connect each one.

First version limits:

- LinkedIn and Facebook only. No other networks in this version.
- Text and image posts only. No video posts.
- No analytics, no team features, no AI writing, and no automatic posting from your blog.

## 1. LinkedIn personal profile: works today

Posting to your own LinkedIn personal profile needs no review from LinkedIn. You can set this up today.

1. Go to the LinkedIn Developers site and sign in with the LinkedIn account you post from.
2. Create an app. Give it a name you will recognize, such as Actus Social.
3. In the app, add the product named Share on LinkedIn. A product here means a permission pack that lets an app do one kind of thing.
4. Copy the client ID and client secret from the app's Auth tab. Think of them as the app's username and password for talking to LinkedIn. Keep the secret private, like a password.
5. Put them in your Actus environment file as LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET, then restart Actus.
6. Open the Social media page in Actus and choose Connect LinkedIn. Sign in with the LinkedIn account you post from and approve the connection. This sign-in step uses OAuth, which is the standard sign-in flow that lets you approve Actus without sharing your LinkedIn password.

That is all you need for personal profile posts. Scheduled posts to your personal profile go out when the tick runs after their date arrives (see section 4 for how the tick runs).

## 2. Two reviews to apply for on January 1, 2027

Two more connections need a review from LinkedIn or Facebook before they work. Do not apply now. Apply when the 100-day challenge starts, on January 1, 2027. The reviews can take days or weeks, so applying at the start of the challenge gives them time to come back while you are posting.

### LinkedIn company pages: Community Management API review

An API (Application Programming Interface) is the way Actus talks to LinkedIn behind the scenes. Posting to a company page needs one extra approval from LinkedIn, called the Community Management API review. Your personal profile does not need this review. Only company pages do.

What LinkedIn asks for in the review:

- Business details, such as your business name and website.
- A privacy policy page on your website that explains what data Actus collects and how it is used.
- A short demo video that shows Actus posting to a company page.

When LinkedIn asks for the redirect web address (URL) for your app, enter exactly this:

`http://localhost:3000/api/social/auth/linkedin/callback`

A redirect web address is the page LinkedIn sends you back to after you approve the connection. It must match exactly, or the sign-in fails.

### Facebook Pages: Facebook App Review

Posting to a Facebook Page needs a Facebook App Review for the permission named pages_manage_posts. A permission is one specific thing Facebook lets an app do. The pages_manage_posts permission lets Actus publish posts to a Page you manage. Personal Facebook profiles cannot be posted to this way. Pages only.

What Facebook asks for in the review:

- Business details, such as your business name and website.
- A privacy policy page on your website that explains what data Actus collects and how it is used.
- A short demo video that shows Actus posting to a Facebook Page.

When Facebook asks for the redirect web address (URL) for your app, enter exactly this:

`http://localhost:3000/api/social/auth/facebook/callback`

It must match exactly, or the sign-in fails.

When you create the Facebook app, copy the app ID and app secret into your Actus environment file as FACEBOOK_APP_ID and FACEBOOK_APP_SECRET, then restart Actus. The app secret is private, like a password.

## 3. After a review is approved

When LinkedIn or Facebook approves a review, connect the page from the Social media page in Actus:

- For a LinkedIn company page, choose Connect LinkedIn again and pick the company page from the list.
- For a Facebook Page, choose Connect Facebook and pick the Page from the list.

Scheduled posts set to that page go out the same way as personal profile posts.

## 4. How scheduled posts go out

Actus publishes scheduled posts through a timer route, not through a timer inside the app. Once a day at 13:00 UTC, Vercel Cron calls GET /api/social/tick on the deployed app, because the shipped vercel.json schedule is Hobby-compatible and Hobby cron jobs run at most once a day. On a paid Vercel plan, edit vercel.json and change the social schedule to `*/5 * * * *` so posts go out within five minutes of their chosen time. That call sends the CRON_SECRET value as the Authorization Bearer token (`Authorization: Bearer <CRON_SECRET>`), and the route only runs when it matches. A manual or external caller may send the same secret as the `x-cron-secret` header instead. The schedule lives in vercel.json in the repo. There is no in-process timer: the app runs serverless, so a timer inside one instance would never fire reliably.

Set CRON_SECRET in the environment (Vercel project settings on a hosted deploy, .env.local locally) to a fresh long random string. Without it, the tick route answers 401 and runs nothing.

Locally, there is no hosted cron. Run the tick by hand when a post is due, with Actus running:

```sh
curl --request POST --header "x-cron-secret: YOUR_CRON_SECRET" http://localhost:3000/api/social/tick
```

A GET request with the same header works too. Keep Actus open until a scheduled post shows Published. If you close Actus before the post goes out, the post waits and goes out the next time you run the tick after its date has arrived.

There is no Run now button in the Social media page yet. The manual curl above is the run now action until that button is added.

## 5. Set a persistent social key before connecting

Social tokens are stored encrypted. The encryption key is ACTUS_SOCIAL_KEY in the environment file: base64 of exactly 32 random bytes. Generate one with:

```sh
openssl rand -base64 32
```

Save it as ACTUS_SOCIAL_KEY in .env.local (or in the Vercel project settings on a hosted deploy), then restart Actus.

Without a persistent key, Actus encrypts tokens with a temporary key that is lost on restart, and every connected account stops working after the next restart. Actus refuses new connections until a persistent key is set, and the refusal page shows a fresh key to save. Check the current status any time at GET /api/social/key-status: it reports whether a key is configured and, when it is not, returns a fresh key to save.

## 6. If your sign-ins disappear after a reseed

Your LinkedIn and Facebook sign-ins are stored as tokens in the local database on your computer. A token is a saved approval that lets Actus post for you without asking you to sign in each time. The tokens are stored encrypted, which means they are scrambled so no one can read them straight from the database file.

A forced reseed wipes the local database and starts it fresh from the seed data. That also wipes the tokens. After a reseed, reconnect LinkedIn and Facebook from the Social media page. Your scheduled posts come back with the seed data. Only the connections need to be set up again.
