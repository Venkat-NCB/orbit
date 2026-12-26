import type { ReactNode } from 'react';
import { Heading } from './Heading.tsx';

interface Paper {
  title: string;
  by: string;
  doi: string;
  gives?: string;
}

const FOUNDATIONS: Paper[] = [
  {
    title: 'Pursuits: Spontaneous Interaction with Displays based on Smooth Pursuit Eye Movement and Moving Targets',
    by: 'Mélodie Vidal, Andreas Bulling and Hans Gellersen, UbiComp 2013',
    doi: '10.1145/2493432.2493477',
    gives: 'The idea: compare the eye’s movement with each moving object’s, and select the one that matches.',
  },
  {
    title: 'Orbits: Gaze Interaction for Smart Watches using Smooth Pursuit Eye Movements',
    by: 'Augusto Esteves, Eduardo Velloso, Andreas Bulling and Hans Gellersen, UIST 2015',
    doi: '10.1145/2807442.2807499',
    gives: 'The interaction: each control has a target circling it, and following the target operates the control.',
  },
];

const OTHER_WORK: Paper[] = [
  {
    title: 'Motion Correlation: Selecting Objects by Matching Their Movement',
    by: 'Velloso and others, ACM TOCHI, 2017',
    doi: '10.1145/3064937',
    gives: 'The general principle, and the warning that dots with nearby starting points are easy to confuse.',
  },
  {
    title: 'Smooth Pursuit Target Speeds and Trajectories',
    by: 'Drewes, Khamis and Alt, MUM 2018',
    doi: '10.1145/3282894.3282913',
    gives: 'Allowing for the eye’s delay.',
  },
  {
    title: 'DialPlates: Enabling Pursuits-Based User Interfaces with Large Target Numbers',
    by: 'Drewes, Khamis and Alt, MUM 2019',
    doi: '10.1145/3365610.3365626',
    gives: 'The test that the eye travels as far as the dot does, a minimum time of agreement, and a pause after a press.',
  },
  {
    title: 'PathSync',
    by: 'Carter and others, CHI 2016',
    doi: '10.1145/2858036.2858284',
    gives: 'Showing a match early, and confirming it only if it lasts.',
  },
  {
    title: 'EyeVote in the Wild',
    by: 'Khamis and others, MUM 2016',
    doi: '10.1145/3012709.3012743',
    gives: 'Why a mistake must be quick to correct.',
  },
  {
    title: 'User Perception of Smooth Pursuit Target Speed',
    by: 'Drewes, Sakel and Hussmann, ETRA 2022',
    doi: '10.1145/3517031.3529234',
    gives: 'The orbit size to start from.',
  },
];

const ORDINARY_CAMERAS: Paper[] = [
  { title: 'EyeFlow', by: 'Hassoumi and others, ETRA 2019', doi: '10.1145/3314111.3319820' },
  { title: 'Pursuits with a single off-the-shelf camera', by: 'Bâce and others, ETRA 2020', doi: '10.1145/3379155.3391315' },
  { title: 'EyeTell', by: 'Bafna and others, ETRA 2021', doi: '10.1145/3448018.3458015' },
  { title: 'Orbiting targets on hand-held phones', by: 'Namnakani and others, CHI 2023', doi: '10.1145/3544548.3580871' },
  { title: 'GazeCast', by: 'Namnakani and others, ETRA 2023', doi: '10.1145/3588015.3589663' },
];

const licence = (file: string) => `${import.meta.env.BASE_URL}licences/${file}`;

function Away({ to, children }: { to: string; children: ReactNode }) {
  return (
    <a href={to} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

function Papers({ list }: { list: Paper[] }) {
  return (
    <ul className="papers">
      {list.map(({ title, by, doi, gives }) => (
        <li key={doi}>
          <Away to={`https://doi.org/${doi}`}>{title}</Away>
          <span>{by}.</span>
          {gives && <span>{gives}</span>}
        </li>
      ))}
    </ul>
  );
}

const Back = () => (
  <p>
    <a href="#">Back to the test page</a>
  </p>
);

export function Credits() {
  return (
    <article className="text">
      <Heading>Credits</Heading>
      <p>
        Orbit puts a published technique into a web page. The technique belongs to the Orbits paper and the work before it,
        and the name Orbit is a nod to that paper. Links open in a new tab.
      </p>
      <Back />

      <h2>Research</h2>
      <Papers list={FOUNDATIONS} />
      <h3>Rules and starting values</h3>
      <Papers list={OTHER_WORK} />
      <h3>Earlier work with ordinary cameras</h3>
      <Papers list={ORDINARY_CAMERAS} />

      <h2>Eye model</h2>
      <p>
        MediaPipe Tasks Vision 0.10.35 and the Face Landmarker model are by Google, under the Apache License 2.0. The model
        has three parts, each with its own model card: Face Mesh V2, Blendshape V2 and BlazeFace short-range.
      </p>
      <p>
        Google’s model cards say that the model is not intended for life-critical decisions. The same is true of Orbit: do
        not rely on it for anything that matters to anyone’s safety.
      </p>
      <ul>
        <li>
          <Away to={licence('mediapipe-apache-2.0.txt')}>Apache License 2.0, from MediaPipe</Away>
        </li>
        <li>
          <Away to={licence('mediapipe-third-party-notices.txt')}>Third-party notices for MediaPipe</Away> (1.4 MB). Version
          0.10.35 comes with no such list, so this is the closest one available, from version 1.5.0. Its opening privacy
          notice is left out, because it describes reporting to Google that version 0.10.35 does not contain.
        </li>
      </ul>

      <h2>Software</h2>
      <p>
        React and React DOM are by Meta, under the <Away to={licence('react-mit.txt')}>MIT License</Away>. Orbit is built and
        tested with Vite, TypeScript, Vitest and Playwright, which are not part of this page.
      </p>

      <h2>Typeface</h2>
      <p>
        Atkinson Hyperlegible Next is by the Braille Institute, under the{' '}
        <Away to={licence('atkinson-hyperlegible-next-ofl-1.1.txt')}>SIL Open Font License 1.1</Away>.
      </p>

      <h2>Words and drawings</h2>
      <p>The passage in the reading task and every drawing here were made for Orbit.</p>
      <Back />
    </article>
  );
}

export function Privacy() {
  return (
    <article className="text">
      <Heading>Privacy</Heading>
      <Back />
      <p>
        The camera’s picture stays in your browser. Each picture is turned into a few numbers about your eyes and head on
        this device, and is then thrown away. Nothing is uploaded, recorded or stored. There are no analytics and no
        trackers.
      </p>
      <p>
        The numbers from your measurements and runs are held in this page’s memory and vanish when you close it. They leave
        the page only if you export them. The exports hold numbers and the note you typed, and never a picture.
      </p>
      <p>
        <strong>GitHub hosts this page</strong> and, like any host, logs the IP address of every visitor. Orbit cannot see or
        change that.
      </p>
      <p>
        <strong>Your browser may remember that you allowed the camera.</strong> It does so for every page at{' '}
        <span className="address">venkat-ncb.github.io</span>, not for Orbit alone. You can take the permission back in your browser’s settings for that
        address.
      </p>
      <p>
        When you stop the camera, its stream and the eye reader both end, so your camera’s light should go out. If it does
        not, close the page.
      </p>
    </article>
  );
}
