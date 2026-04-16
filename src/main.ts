import { Game } from './game/game';

const canvas = document.getElementById('game') as HTMLCanvasElement | null;
if (!canvas) {
  throw new Error('Canvas element #game not found.');
}

const startOverlay = document.getElementById('start-overlay') as HTMLElement;
const overOverlay = document.getElementById('over-overlay') as HTMLElement;
const hud = document.getElementById('hud') as HTMLElement;
const statDistance = document.getElementById('stat-distance') as HTMLElement;
const statScore = document.getElementById('stat-score') as HTMLElement;
const statBest = document.getElementById('stat-best') as HTMLElement;

hud.classList.add('hidden');

const game = new Game(canvas, {
  onGameOver: (result) => {
    statDistance.textContent = Math.floor(result.distance).toString();
    statScore.textContent = Math.floor(result.score).toLocaleString();
    statBest.textContent = Math.floor(result.best).toLocaleString();
    overOverlay.classList.remove('hidden');
    hud.classList.add('hidden');
  },
  onStart: () => {
    startOverlay.classList.add('hidden');
    overOverlay.classList.add('hidden');
    hud.classList.remove('hidden');
  }
});

/**
 * Global handler to kick off or reset a run from any UI state.
 */
const handleDropIn = () => {
  if (!game.isRunning()) {
    game.start();
  }
};

window.addEventListener('keydown', (event) => {
  if (event.code === 'Space' || event.code === 'Enter') {
    event.preventDefault();
    handleDropIn();
  }
  if (event.code === 'KeyR') {
    event.preventDefault();
    handleDropIn();
  }
});

window.addEventListener('pointerdown', () => {
  handleDropIn();
});

game.boot();
