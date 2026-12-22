import {test} from 'node:test';
import assert from 'node:assert/strict';
import {facebookAttachmentSummary,listFacebookAttachments,serveFacebookAttachment} from '../lib/facebook-attachments.ts';

const fileUrl='https://scontent.example.fbcdn.net/source';
const previewUrl='https://scontent.example.fbcdn.net/preview';
const accountToken='server-only-token';

test('Facebook attachment metadata omits CDN URLs and previews use the private image endpoint',async()=>{
  const files=await listFacebookAttachments('mid.known',accountToken,'v27.0',async(url,init)=>{
    assert.equal(url.hostname,'graph.facebook.com');
    assert.equal(init.headers.Authorization,'Bearer '+accountToken);
    return Response.json({attachments:{data:[
      {id:'attachment1',name:'Roof.jpg',mime_type:'image/jpeg',image_data:{url:fileUrl,preview_url:previewUrl}},
      {id:'untrusted',file_url:'https://fbcdn.net.example.test/private'}
    ]}});
  });
  assert.deepEqual(files.map(facebookAttachmentSummary),[{id:'attachment1',name:'Roof.jpg',kind:'image',size:undefined}]);
  const result=await serveFacebookAttachment(files[0],{preview:true,download:false,range:null},async(url,init)=>{
    assert.equal(url.href,previewUrl);
    assert.equal(init.headers.Authorization,undefined);
    return new Response('image-bytes',{headers:{'Content-Type':'image/jpeg'}});
  });
  assert.equal(result.headers.get('Content-Type'),'image/jpeg');
  assert.match(result.headers.get('Content-Disposition'),/^inline/);
  assert.equal(result.headers.get('Cache-Control'),'private, no-store');
  assert.equal(await result.text(),'image-bytes');
});

test('Facebook attachments reject untrusted redirects and serve active content as downloads',async()=>{
  const file={id:'1',name:'test.svg',kind:'image',url:new URL(fileUrl)};
  const options={preview:false,download:false,range:null};
  await assert.rejects(serveFacebookAttachment(file,options,async()=>new Response(null,{
    status:302,headers:{Location:'http://127.0.0.1/internal'}
  })),/unavailable from Facebook/);
  const result=await serveFacebookAttachment(file,options,async()=>new Response('<svg></svg>',{
    headers:{'Content-Type':'image/svg+xml'}
  }));
  assert.equal(result.headers.get('Content-Type'),'application/octet-stream');
  assert.match(result.headers.get('Content-Disposition'),/^attachment/);
  assert.equal(await result.text(),'<svg></svg>');
  await assert.rejects(serveFacebookAttachment({...file,size:60*1024*1024},options,async()=>{
    throw new Error('oversized file must not be fetched');
  }),/50 MB/);
});
