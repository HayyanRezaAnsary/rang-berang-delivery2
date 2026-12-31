# Rang Berang Delivery: foundation
Contains: API, PostgreSQL migration, basic admin page.
Not included yet: Android app, React admin, live tracking and maps, push, WebSockets (admin page polls), documents, payments, incentives, attendance, support, Docker/Nginx, tests.

## Run (Node 22.9+, PostgreSQL)
    cd backend
    cp .env.example .env    # fill in values
    npm install
    npm run migrate
    npm start               # admin page: http://localhost:4000
In production set NODE_ENV=production and put it behind HTTPS. One reverse proxy is assumed.
