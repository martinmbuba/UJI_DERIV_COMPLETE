UJI Deriv Auto Bot - Ready Project (placeholder token)

Instructions:
1. Unzip the package and open in VS Code.
2. Copy backend/.env.example to backend/.env and paste your real DERIV_TOKEN into backend/.env:
   DERIV_TOKEN=YOUR_REAL_TOKEN_HERE
3. In terminal:
   cd backend
   npm install
   npm start
4. Open browser at http://localhost:3000

Notes:
- The backend will attempt to connect to Deriv on start. If your network blocks outbound websockets, the connection may fail.
- Auto-trade is disabled by default. Toggle 'Auto Trade' on each market card to enable immediate auto-buy on prediction change.
- The project uses a simple SMA-based predictor. Replace computeSimplePrediction() in backend/server.js with your model for better performance.
- DO NOT commit your real token to source control.
