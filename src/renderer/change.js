// Changing a picture or going on with a clip: the words both screens use, shared by the PC window and the phone page.
'use strict';
const CHANGE = {
  edit: { title: 'Change this picture', hint: 'What should change? For example: make it night, remove the car, give the fox a green scarf', note: 'The original stays as it is. The new picture appears in the chat.', go: 'Change it', need: 'Say what to change first.', none: 'This ComfyUI has no model that can change a picture (Flux 2 Klein or Flux Kontext).' },
  animate: { title: 'Turn into a video', hint: 'How should it move? For example: the camera moves closer, leaves blow in the wind (you can leave this empty)', note: 'Makes a clip of about 3 seconds. It takes several minutes, and you can keep using the app.', go: 'Make the video', none: 'This ComfyUI has no image-to-video model A. I. Studio knows (Wan 2.2).' },
  continue: { title: 'Continue this clip', hint: 'What happens next? For example: the boat reaches the shore (leave it empty to go on the same way)', note: 'About 3 seconds are added, starting from this last picture. You get one longer clip, and the original stays. The picture can drift a little each time, so two to four rounds work best. It takes several minutes.', go: 'Continue it', none: 'This ComfyUI has no image-to-video model A. I. Studio knows (Wan 2.2).' },
};
